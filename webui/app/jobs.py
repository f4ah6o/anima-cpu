"""The queue: takes requests, draws them one after another, and stores the pictures."""
from __future__ import annotations

import asyncio
import base64
import itertools
import json
import os
import random
import re
import secrets
import time
from collections import deque
from datetime import datetime
from pathlib import Path

from . import meta
from .config import Config, version
from .engine import LOOK, Cancelled, Engine, EngineError, child_setup, mem_available
from .httpd import log
from .library import Library
from .loras import Loras
from .thumbs import Thumbs
from .timing import Clock, Timing, fast_active, fast_align, first_pass

SAMPLERS = ("euler", "euler_a", "heun", "dpm2", "dpm++2s_a", "dpm++2m", "dpm++2mv2", "ipndm", "ipndm_v", "lcm",
            "ddim_trailing", "tcd", "res_multistep", "res_2s", "er_sde", "euler_cfg_pp", "euler_a_cfg_pp", "euler_ge",
            "dpm++2m_sde", "dpm++2m_sde_bt", "lms")
SCHEDULERS = ("beta", "simple", "sgm_uniform", "discrete", "karras", "exponential", "gits", "smoothstep",
              "kl_optimal", "lcm", "bong_tangent", "logit_normal", "flux", "flux2")
UPSCALERS = ("Latent", "Latent (bicubic)", "Latent (nearest-exact)", "Latent (antialiased)", "Lanczos", "Nearest")
SEED_MAX = 2 ** 32 - 1
# name: (type, default, minimum, maximum) or (type, default, choices)
FIELDS = {
    "prompt": (str, "", 0, 8000), "prefix": (str, "", 0, 1000), "negative": (str, "", 0, 8000),
    "width": (int, 512, 256, 2048), "height": (int, 512, 256, 2048),
    "steps": (int, 4, 1, 60), "cfg": (float, 1.0, 1.0, 15.0), "seed": (int, -1, -1, SEED_MAX),
    "sampler": (str, "euler", SAMPLERS), "scheduler": (str, "beta", SCHEDULERS),
    "hires": (str, "auto", ("auto", "on", "off")), "hires_sigma": (float, 0.8, 0.1, 1.0),
    "hires_steps": (int, 1, 1, 20), "hires_ratio": (float, 0.5, 0.35, 0.9), "hires_upscaler": (str, "Latent", UPSCALERS),
    "fast": (bool, False), "face_fix": (bool, True),
    "ref": (str, "", 0, 200), "ref_strength": (float, 1.0, 0.0, 2.0), "ref_mode": (str, "cs", ("cs", "char")),
    "ref_mp": (float, 0.25, 0.1, 1.0),
    "init": (str, "", 0, 200), "init_strength": (float, 0.6, 0.05, 1.0), "mask": (str, "", 0, 200),
    "eta": (float, -1.0, -1.0, 2.0), "flow_shift": (float, 0.0, 0.0, 12.0),
    "cache": (str, "off", ("off", "easycache", "dbcache", "taylorseer", "spectrum")),
    "cache_threshold": (float, 0.2, 0.01, 2.0),
    "sigmas": (str, "", 0, 400), "sample_args": (str, "", 0, 400),
    "column": (str, "", 0, 200), "line": (str, "", 0, 200),  # its place in a comparison table
}


def _clean(name: str, value):
    kind, default, *limits = FIELDS[name]
    if value is None:
        return default
    if kind is bool:
        if not isinstance(value, bool):
            raise ValueError(f"{name}: 真偽値を指定してください")
        return value
    if kind in (int, float):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            raise ValueError(f"{name}: 数値を指定してください")
        value = kind(value)
        if not limits[0] <= value <= limits[1]:
            raise ValueError(f"{name}: {limits[0]}〜{limits[1]} の範囲で指定してください")
        return round(value, 4) if kind is float else value
    if not isinstance(value, str):
        raise ValueError(f"{name}: 文字列を指定してください")
    if len(limits) == 1:
        if value not in limits[0]:
            raise ValueError(f"{name}: 使えない値です({value[:40]})")
    elif len(value) > limits[1]:
        raise ValueError(f"{name}: 長すぎます")
    return value


def normalize(raw: dict) -> dict:
    """Check everything a browser sends; what is left out gets its default."""
    p = {name: _clean(name, raw.get(name)) for name in FIELDS}
    p["width"], p["height"] = (int(p[k]) // 16 * 16 for k in ("width", "height"))
    if p["width"] * p["height"] < 256 * 256 or p["width"] * p["height"] > 4_200_000:
        raise ValueError("大きさは 256×256 から約 4 メガピクセルまでです")
    if p["sigmas"]:
        try:
            sigmas = [float(x) for x in p["sigmas"].replace(" ", "").split(",") if x]
            if not 2 <= len(sigmas) <= 100 or any(not 0 <= s <= 1 for s in sigmas):
                raise ValueError
        except ValueError:
            raise ValueError("シグマは 0〜1 の数をコンマ区切りで 2 つ以上並べてください(例: 1.0, 0.7, 0.3, 0)") from None
    loras = raw.get("loras") or []
    if not isinstance(loras, list) or len(loras) > 8:
        raise ValueError("LoRA は 8 個までです")
    p["loras"] = []
    for x in loras:
        weight = x.get("weight", 1.0) if isinstance(x, dict) else None
        if not isinstance(weight, (int, float)) or not -4 <= weight <= 4 or not isinstance(x.get("id", x.get("name")), str):
            raise ValueError("LoRA の指定が正しくありません")
        p["loras"].append({"id": str(x.get("id") or x["name"]), "name": str(x.get("name") or ""), "weight": round(weight, 3)})
    return p


def expand(text: str, rng: random.Random, folder: Path) -> str:
    """{a|b|c} becomes one of them, __name__ a line of wildcards/name.txt."""
    def line(m):
        path = (folder / f"{m.group(1)}.txt").resolve()
        if folder.resolve() not in path.parents or not path.is_file():
            return m.group(0)
        rows = [r.strip() for r in path.read_text(encoding="utf-8", errors="replace").splitlines()]
        rows = [r for r in rows if r and not r.startswith("#")]
        return rng.choice(rows) if rows else ""
    for _ in range(8):
        new = re.sub(r"__([\w\-/]+?)__", line, text)
        new = re.sub(r"\{([^{}]*\|[^{}]*)\}", lambda m: rng.choice(m.group(1).split("|")).strip(), new)
        if new == text:
            break
        text = new
    return text


class Job:
    ids = itertools.count(1)

    def __init__(self, params: dict, batch: str, template: str = "", repeat: bool = False):
        self.id = next(Job.ids)
        self.params, self.batch, self.template, self.repeat = params, batch, template, repeat
        self.cancel = asyncio.Event()
        self.started = self.begun = 0.0
        self.clock: Clock | None = None  # while it is being drawn
        self.at = {"stage": "wait", "pass": 0, "passes": 1, "step": 0, "total": 0, "preview": 0}
        self.preview = b""

    def progress(self) -> dict:
        now = time.monotonic()
        left = self.clock and self.clock.time(now)
        return {"id": self.id, **self.at, "elapsed": round(now - self.begun, 2) if self.clock else 0.0,
                "time": left and [round(x, 2) for x in left], "pace": round(self.clock.pace, 3) if left else 1.0}

    def public(self) -> dict:
        p = self.params
        return {"id": self.id, "batch": self.batch, "prompt": p["prompt"][:240], "w": p["width"], "h": p["height"],
                "seed": p["seed"], "repeat": self.repeat}


class Queue:
    def __init__(self, config: Config, engine: Engine, library: Library, loras: Loras, thumbs: Thumbs, publish):
        self.config, self.engine, self.library, self.loras, self.thumbs = config, engine, library, loras, thumbs
        self.publish = publish
        self.timing = Timing(library, config)
        self.waiting: deque[Job] = deque()
        self.current: Job | None = None
        self.paused = False
        self.wake: asyncio.Event | None = None  # made by run(), in the event loop
        self.failures = 0
        self.saving: set[asyncio.Task] = set()
        self.last_ref, self.last_loras = None, []

    # --- asking for pictures ---
    def submit(self, raw: dict, count: int = 1, repeat: bool = False, variants: list | None = None, front=False) -> list[int]:
        if not isinstance(count, int) or not 1 <= count <= 100:
            raise ValueError("枚数は 1〜100 です")
        variants = variants or [{}]
        if len(variants) * count + len(self.waiting) > 500:
            raise ValueError("待ち列は 500 枚までです")
        made = []
        batch = ("t" if len(variants) > 1 else "") + secrets.token_hex(4)  # t: a comparison table
        for change in variants:
            base = normalize({**raw, **change})
            if not base["prompt"].strip() and not base["init"] and not base["ref"]:
                raise ValueError("描きたいものをプロンプトに書いてください")
            for x in base["loras"]:
                item = self.loras.find(x["id"]) or self.loras.find(x["name"])
                if not item:
                    raise ValueError(f"LoRA が見つかりません: {x['name'] or x['id']}")
                x["id"], x["name"] = item["id"], item["name"]
            for key, folder in (("ref", self.config.refs), ("init", self.config.inputs), ("mask", self.config.inputs)):
                if base[key] and self.input(folder, base[key]) is None:
                    raise ValueError(f"画像が見つかりません: {base[key]}")
            if base["ref"] and not self.config.snapref.is_file():
                raise ValueError("参照画像を使うには、先に install.sh --snapref でアダプタを入れてください")
            if fast_active(base, self.config.fast_available):
                base["width"], base["height"] = fast_align(base["width"], base["height"])
            made.append(base)
        jobs = []
        start = raw.get("seed", -1)
        shared = random.randint(0, SEED_MAX) if len(variants) > 1 and start in (-1, None) else None
        for base in made:
            for i in range(count):
                p = {**base, "loras": [dict(x) for x in base["loras"]]}
                if p["seed"] < 0:
                    p["seed"] = (shared + i) % (SEED_MAX + 1) if shared is not None else random.randint(0, SEED_MAX)
                else:
                    p["seed"] = (p["seed"] + i) % (SEED_MAX + 1)
                template = p["prompt"]
                p["prompt"] = expand(template, random.Random(p["seed"]), self.config.wildcards)
                jobs.append(Job(p, batch, template if template != p["prompt"] else "", repeat and i == count - 1))
        if front:
            self.waiting.extendleft(reversed(jobs))
        else:
            self.waiting.extend(jobs)
        self.failures = 0
        self._wake()
        self.changed()
        return [j.id for j in jobs]

    def _wake(self) -> None:
        if self.wake:
            self.wake.set()

    @staticmethod
    def input(folder: Path, name: str) -> Path | None:
        path = folder / name
        return path if name == os.path.basename(name) and not name.startswith(".") and path.is_file() else None

    def act(self, action: str, job: int | None = None) -> None:
        mine = [j for j in (self.current, *self.waiting) if j and (job is None or j.id == job)]
        if action == "cancel":  # one picture; with a repeating request, that ends too
            for j in mine if job is not None else [self.current] if self.current else []:
                j.repeat = False
                if j is self.current:
                    j.cancel.set()
                else:
                    self.waiting.remove(j)
        elif action == "clear":
            self.waiting.clear()
            if self.current:
                self.current.repeat = False
        elif action == "stop":
            self.act("clear")
            self.act("cancel")
        elif action == "norepeat":
            for j in mine:
                j.repeat = False
        elif action == "first":
            for j in mine:
                if j is not self.current:
                    self.waiting.remove(j)
                    self.waiting.appendleft(j)
        elif action in ("pause", "resume"):
            self.paused = action == "pause"
            self.failures = 0
            self._wake()
        else:
            raise ValueError("unknown action")
        self.changed()

    def status(self) -> dict:
        left = self.estimate(j.params for j in self.waiting)
        return {"paused": self.paused, "current": self.current and {**self.current.public(), "progress": self.current.progress()},
                "waiting": [j.public() for j in itertools.islice(self.waiting, 60)], "count": len(self.waiting),
                "left": None if None in left else round(sum(left), 1)}

    def changed(self) -> None:
        self.publish("queue", self.status())

    def estimate(self, pictures) -> list[float | None]:
        """Seconds for each of these pictures; None where this computer has not shown it yet."""
        known: dict[str, float | None] = {}  # most differ only in what is drawn
        out = []
        for p in pictures:
            key = p and repr([v for k, v in p.items() if k not in ("prompt", "prefix", "negative", "seed", "column", "line")])
            if key not in known:
                seconds = self.timing.total(p, self.tiled(p)) if p else None
                known[key] = seconds and round(seconds, 2)
            out.append(known[key])
        return out

    def tiled(self, p: dict) -> bool:
        """Whether the picture is converted in pieces: slower, but the full VAE takes 7 GB for every megapixel it writes,
        and the tiny one 2.3 GB for every megapixel it reads."""
        c = self.config
        need = p["width"] * p["height"] / 1e6 * ((2.3 if p["init"] else 0) if c["decoder"] == "tae" else 7.5)
        return c["tiling"] or bool(need) and need * 1.2 + 1.2 > mem_available() / 1e9 > 0

    # --- drawing them ---
    async def run(self) -> None:
        self.wake = asyncio.Event()
        while True:
            while self.paused or not self.waiting:
                self.wake.clear()
                if not self.waiting:
                    self.engine.release()
                await self.wake.wait()
            job = self.current = self.waiting.popleft()
            self.changed()
            try:
                await self._draw(job)
                if not self.waiting and self.saving:  # nothing to hurry for: the picture is announced before the end of its job
                    await asyncio.wait(self.saving)
                self.failures = 0
                if job.repeat:
                    again = {**job.params, "seed": random.randint(0, SEED_MAX), "prompt": job.template or job.params["prompt"]}
                    again["prompt"] = expand(again["prompt"], random.Random(again["seed"]), self.config.wildcards)
                    self.waiting.append(Job(again, job.batch, job.template, True))
            except Cancelled:
                self.publish("cancelled", {"id": job.id})
            except (EngineError, OSError, ValueError) as e:
                log(f"job {job.id}: {e}")
                self.failures += 1
                if self.failures > 1 and self.waiting:
                    self.paused = True  # the rest would most likely fail the same way
                self.publish("failed", {"id": job.id, "message": str(e), "paused": self.paused, "log": list(self.engine.lines)[-30:]})
            except Exception as e:  # a mistake in here must not end the queue
                log(f"job {job.id}: {type(e).__name__}: {e}")
                self.publish("failed", {"id": job.id, "message": f"{type(e).__name__}: {e}", "paused": False, "log": []})
            finally:
                self.current = None
                if self.paused or not self.waiting:  # otherwise the next one starts now, and that is news enough
                    self.changed()

    async def _prepare(self, source: Path, w: int, h: int, mask=False) -> str:
        """A picture cropped and resized to the size to draw, as base64. (The engine alone would do it coarsely.)"""
        out = self.engine.dir / f"in-{secrets.token_hex(4)}.png"
        script = out.with_suffix(".dgl")
        script.write_text(f"""# version: 0.0.0
fn main() {{
    image = image::load({json.dumps(str(source))}, channels = {1 if mask else 3})
    shape = tensor::shape(image)
    cw = math::min(shape[1], math::floor(shape[2] * {w} / {h}))
    ch = math::min(shape[2], math::floor(shape[1] * {h} / {w}))
    cut = tensor::crop(image, axes = [1, 2], start = [math::floor((shape[1] - cw) / 2), math::floor((shape[2] - ch) / 2)], size = [cw, ch])
    return image::save({json.dumps(str(out))}, tensor::interpolate(cut, size = [{w}, {h}], axes = [1, 2], mode = "{'bilinear' if mask else 'lanczos'}", antialias = true))
}}
""", encoding="utf-8")
        try:
            await self._script(script)
            return base64.b64encode(out.read_bytes()).decode()
        except OSError:
            raise EngineError("元の画像を読み込めませんでした") from None
        finally:
            script.unlink(missing_ok=True)
            out.unlink(missing_ok=True)

    async def _script(self, script: Path) -> None:
        proc = await asyncio.create_subprocess_exec(
            str(self.config.bin / "sd-cli"), "-M", "dgl", "--script", str(script), "--log-level", "error",
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            preexec_fn=child_setup(0))
        err = (await proc.communicate())[1]
        if proc.returncode:
            log(f"script: {err.decode(errors='replace').strip()[-300:]}")

    async def _merge(self, drawn: bytes, before: str, mask: str) -> bytes:
        """Put the redrawn part into the picture it came from, so that not a pixel changes outside of it."""
        base = self.engine.dir / f"merge-{secrets.token_hex(4)}"
        files = {name: base.with_name(f"{base.name}-{name}") for name in ("a.png", "b.png", "m.png", "out.png", "x.dgl")}
        path = {k: json.dumps(str(v)) for k, v in files.items()}
        try:
            files["a.png"].write_bytes(base64.b64decode(before))
            files["b.png"].write_bytes(drawn)
            files["m.png"].write_bytes(base64.b64decode(mask))
            files["x.dgl"].write_text(f"""# version: 0.0.0
fn main() {{
    a = image::to_f32(image::load({path["a.png"]}, channels = 3))
    b = image::to_f32(image::load({path["b.png"]}, channels = 3))
    m = image::to_f32(image::load({path["m.png"]}, channels = 1))
    soft = tensor::gaussian_blur(m, sigma = 5, radius = 12, axes = [0, 1])
    return image::save({path["out.png"]}, image::to_u8(tensor::lerp(a, b, soft)))
}}
""", encoding="utf-8")
            await self._script(files["x.dgl"])
            return files["out.png"].read_bytes()
        except OSError:
            return drawn  # better the engine's own result than none
        finally:
            for f in files.values():
                f.unlink(missing_ok=True)

    async def request(self, p: dict) -> dict:
        """The settings in the words of sd-server."""
        c = self.config
        loop = asyncio.get_running_loop()
        text = ", ".join(t for t in (p["prefix"].strip(" ,\n"), p["prompt"].strip(" ,\n")) if t)
        sample = {"sample_steps": p["steps"], "sample_method": p["sampler"], "scheduler": p["scheduler"],
                  "guidance": {"txt_cfg": p["cfg"]}}
        if p["eta"] >= 0:
            sample["eta"] = p["eta"]
        if p["flow_shift"]:
            sample["flow_shift"] = p["flow_shift"]
        if p["sample_args"]:
            sample["extra_sample_args"] = p["sample_args"]
        r = {"prompt": text, "negative_prompt": p["negative"] if p["cfg"] > 1 else "", "seed": p["seed"], "batch_count": 1,
             "width": p["width"], "height": p["height"], "sample_params": sample, "preview": c["preview"],
             "output_format": "png" if p["mask"] else c["format"], "output_compression": c["quality"],
             "embed_image_metadata": c["embed"] and c["format"] != "png" and not p["mask"]}
        if p["cache"] != "off":
            r["cache_mode"] = p["cache"]
            r["cache_option"] = f"threshold={p['cache_threshold']}" if p["cache"] != "spectrum" else ""
        if p["sigmas"]:
            sample["custom_sigmas"] = [float(x) for x in p["sigmas"].split(",") if x.strip()]
        if fast_active(p, c.fast_available):
            r["width"], r["height"] = fast_align(p["width"], p["height"])
            r["fast"] = True
            r["face_fix"] = p["face_fix"]
        else:
            small = first_pass(p, False)
            if small:
                n, s = p["hires_steps"], p["hires_sigma"]
                r["width"], r["height"] = small
                r["hires"] = {"enabled": True, "target_width": p["width"], "target_height": p["height"],
                              "upscaler": p["hires_upscaler"], "custom_sigmas": [round(s * (n - i) / n, 4) for i in range(n + 1)]}
        if p["init"]:
            source = self.input(c.inputs, p["init"])
            if not source:
                raise EngineError("元の画像が見つかりません")
            r["init_image"] = await self._prepare(source, p["width"], p["height"])
            r["strength"] = 1.0
            if not p["sigmas"]:  # noise up to exactly the chosen strength, whatever the number of steps
                n, s = p["steps"], p["init_strength"]
                sample["custom_sigmas"] = [round(s * (n - i) / n, 4) for i in range(n + 1)]
            if p["mask"]:
                mask = self.input(c.inputs, p["mask"])
                if not mask:
                    raise EngineError("塗った範囲の画像が見つかりません")
                r["mask_image"] = await self._prepare(mask, p["width"], p["height"], mask=True)
        if self.tiled(p):
            r["vae_tiling_params"] = {"enabled": True}
        if p["ref"]:
            ref = self.input(c.refs, p["ref"])
            if not ref:
                raise EngineError("参照画像が見つかりません")
            r["ref_images"] = [base64.b64encode(await loop.run_in_executor(None, ref.read_bytes)).decode()]
        r["lora"] = []
        for x in p["loras"]:
            item = self.loras.find(x["id"]) or self.loras.find(x["name"])
            if not item:
                raise EngineError(f"LoRA が見つかりません: {x['name']}")
            path, converted = await loop.run_in_executor(None, self.loras.ready, item)
            if converted:
                self.publish("notice", {"text": f"LoRA「{item['name']}」を変換して保存しました。次回からそのまま使います"})
            r["lora"].append({"path": path, "multiplier": x["weight"]})
        return r

    async def _draw(self, job: Job) -> None:
        p, c = job.params, self.config
        job.started, job.begun = time.time(), time.monotonic()
        snapref = (p["ref_strength"], p["ref_mode"], p["ref_mp"]) if p["ref"] else None
        cold = self.engine.proc is None or self.engine.key != self.engine._key(snapref)
        ref, loras = (p["ref"], p["ref_mp"], p["ref_mode"]), [x["id"] for x in p["loras"]]
        clock = job.clock = self.timing.clock(
            p, job.begun, cold, "" if not p["ref"] else "known" if ref == self.last_ref else "new",
            loras != ([] if cold else self.last_loras), self.tiled(p))

        def show(stage, passed=0, step=0, count=0, preview=None):
            at = {"stage": stage, "pass": passed, "passes": len(clock.stages), "step": step, "total": count,
                  "preview": job.at["preview"] if preview is None else preview}
            if at != job.at:
                job.at = at
                self.publish("progress", job.progress())

        def seen(state: dict) -> None:
            shown = None
            if state.get("preview"):
                v = state["preview"]
                shown = v["pass"] * 1000 + v["step"]
                if shown != job.at["preview"]:
                    job.preview = base64.b64decode(v["b64_json"])
            at = clock.see(state["progress"], time.monotonic() - LOOK / 2)  # it happened since the last look
            if at:
                show(*at, shown)

        show("load")
        body = await self.request(p)
        if job.cancel.is_set():
            raise Cancelled
        await self.engine.ensure(snapref)
        if job.cancel.is_set():
            raise Cancelled
        try:
            answer = await self.engine.draw(body, seen, job.cancel)
        except Cancelled:
            clock.learn(time.monotonic(), whole=False)
            raise
        self.last_ref, self.last_loras = ref if p["ref"] else self.last_ref, loras
        seconds = time.monotonic() - job.begun
        data = base64.b64decode(answer["result"]["images"][0]["b64_json"])
        if p["mask"]:
            data = await self._merge(data, body["init_image"], body["mask_image"])
        end = time.monotonic()
        task = asyncio.ensure_future(self._save(job, data, round(seconds, 2)))  # the next picture need not wait for this
        self.saving.add(task)
        task.add_done_callback(self.saving.discard)
        clock.learn(end)

    async def _save(self, job: Job, data: bytes, seconds: float) -> None:
        c, p = self.config, job.params
        kept = {k: v for k, v in p.items() if v != FIELDS.get(k, (0, None))[1] or k in ("prompt", "width", "height", "steps", "cfg", "seed", "sampler", "scheduler")}
        if not fast_active(p, c.fast_available):
            kept.pop("fast", None)
            kept.pop("face_fix", None)
        kept.update(model=re.sub(r"\.(gguf|safetensors)$", "", c["model"]), batch=job.batch, seconds=seconds)
        if c["decoder"] != "tae":
            kept["decoder"] = c["decoder"]
        if job.template:
            kept["template"] = job.template
        kept["kind"] = "ref" if p["ref"] else "edit" if p["mask"] else "init" if p["init"] else ""
        full = {**p, "prompt": ", ".join(t for t in (p["prefix"].strip(" ,"), p["prompt"]) if t)}

        def store():
            now = datetime.now()
            folder = c.outputs / now.strftime("%Y-%m-%d")
            folder.mkdir(exist_ok=True)
            body = data
            kind = "png" if p["mask"] else c["format"]
            if kind == "png":
                body = meta.png_with_text(data, {"parameters": meta.to_a1111(full, c["model"], version()),
                                                 meta.OWN: json.dumps(kept, ensure_ascii=False)} if c["embed"] else {})
            path = folder / f"{now:%H%M%S}-{p['seed']}.{kind}"
            n = 1
            while path.exists():
                n += 1
                path = folder / f"{now:%H%M%S}-{p['seed']}-{n}.{kind}"
            part = path.with_name(f".{path.name}.part")
            part.write_bytes(body)
            os.replace(part, path)
            uid = secrets.token_hex(6)
            self.library.add(uid, path, p["width"], p["height"], kept, seconds)
            if p["ref"]:
                self._prune_references()
            return uid, path
        try:
            uid, path = await asyncio.get_running_loop().run_in_executor(None, store)
        except OSError as e:
            self.publish("failed", {"id": job.id, "message": f"画像を保存できませんでした: {e.strerror}", "paused": False, "log": []})
            return
        self.publish("done", {"id": job.id, "uid": uid, "seconds": seconds})
        self.publish("library", {"rev": self.library.rev})
        asyncio.ensure_future(self.thumbs.get(uid, path))

    def _prune_references(self) -> None:
        """What SnapRef read from the reference pictures is about 235 MB each: keep the ones used last."""
        files = sorted((self.config.refs / "cache").glob("*.snapref"), key=lambda f: max(f.stat().st_atime, f.stat().st_mtime))
        for old in files[:-self.config["snapref_keep"]]:
            old.unlink(missing_ok=True)
