"""Makes thumbnails with the engine's own image code (sd-cli in its script mode, about 50 ms a picture, no model).

This needs no image library for Python. Several pictures go into one run, the newest requests first, at the lowest
priority, so that drawing is not slowed down.
"""
from __future__ import annotations

import asyncio
import json
import os
import tempfile
from pathlib import Path

from . import meta
from .config import Config
from .engine import child_setup
from .httpd import log

SIDE = 360  # the shorter side
BATCH = 12

_SCRIPT = """# version: 0.0.0
var {
    items = %s
    side = %d
}
fn one(item, side) {
    image = image::load(item.path, channels = 3)
    shape = tensor::shape(image)
    short = math::min(shape[1], shape[2])
    size = [math::floor(shape[1] * math::min(side, short) / short), math::floor(shape[2] * math::min(side, short) / short)]
    small = tensor::interpolate(image, size = size, axes = [1, 2], mode = "bilinear", antialias = true)
    image::save(item.color, tensor::interpolate(small, size = [1, 1], axes = [1, 2], mode = "bilinear", antialias = true))
    return image::save(item.thumb, small, quality = 80)
}
fn main() {
    return {done = map(items, process = one, side = side)}
}
"""


class Thumbs:
    def __init__(self, config: Config, on_color):
        self.config, self.on_color = config, on_color
        self.waiting: dict[str, tuple[Path, asyncio.Future]] = {}
        self.running: dict[str, asyncio.Future] = {}
        self.workers = 0
        self.most = max(1, min(4, (os.cpu_count() or 2) // 4))
        self.busy = lambda: False  # set by the application: drawing now

    def path(self, uid: str) -> Path:
        return self.config.thumbs / uid[:2] / f"{uid}.webp"

    async def get(self, uid: str, source: Path) -> Path:
        path = self.path(uid)
        if path.exists():
            return path
        future = self.running.get(uid)
        if not future:
            entry = self.waiting.pop(uid, None)  # asked for again: to the front
            future = entry[1] if entry else asyncio.get_running_loop().create_future()
            self.waiting[uid] = (source, future)
            if self.workers < (1 if self.busy() else self.most):
                self.workers += 1
                asyncio.ensure_future(self._work())
        await asyncio.shield(future)
        return path

    async def _work(self) -> None:
        try:
            await asyncio.sleep(0.004)  # let the requests of one screenful arrive
            while self.waiting:
                batch = [(uid, *self.waiting.pop(uid)) for uid in list(self.waiting)[-BATCH:]]
                for uid, _, future in batch:
                    self.running[uid] = future
                try:
                    if not await self._run([(uid, src) for uid, src, _ in batch]) and len(batch) > 1:
                        for uid, src, _ in batch:  # one bad file spoils the whole run: find it
                            if not self.path(uid).exists():
                                await self._run([(uid, src)])
                except OSError as e:
                    log(f"thumbnails: {e}")
                for uid, _, future in batch:
                    self.running.pop(uid, None)
                    if not future.done():
                        future.set_result(None)
        finally:
            self.workers -= 1

    async def _run(self, items) -> bool:
        with tempfile.TemporaryDirectory(prefix="anima-thumb-") as tmp:
            rows = [{"path": str(src), "thumb": f"{tmp}/{uid}.webp", "color": f"{tmp}/{uid}.png"} for uid, src in items]
            listed = "[" + ", ".join("{" + ", ".join(f"{k} = {json.dumps(v)}" for k, v in r.items()) + "}"
                                     for r in rows) + "]"
            script = Path(tmp, "thumbs.dgl")
            script.write_text(_SCRIPT % (listed, SIDE), encoding="utf-8")
            proc = await asyncio.create_subprocess_exec(
                str(self.config.bin / "sd-cli"), "-M", "dgl", "--script", str(script), "--log-level", "error", cwd=tmp,
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
                preexec_fn=child_setup(10, idle=True))
            err = (await proc.communicate())[1]
            colors = {}
            for uid, _ in items:
                small, color = Path(tmp, f"{uid}.webp"), Path(tmp, f"{uid}.png")
                if small.exists():
                    target = self.path(uid)
                    target.parent.mkdir(exist_ok=True)
                    part = target.with_suffix(".part")
                    part.write_bytes(small.read_bytes())
                    os.replace(part, target)
                    try:
                        colors[uid] = meta.average_color(color.read_bytes())
                    except (OSError, KeyError, IndexError):
                        pass
            if colors:
                self.on_color(colors)
            if proc.returncode and len(items) == 1:
                log(f"thumbnails: {items[0][1].name}: {err.decode(errors='replace').strip()[-200:]}")
            return proc.returncode == 0
