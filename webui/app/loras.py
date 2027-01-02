"""Finds LoRAs in the LoRA folders, whatever format they are in, and has them ready for the engine.

A LoRA in another format is converted once (convert_lora.py); after that the converted copy is found by its weights and
used. The same LoRA in two formats is shown once.
"""
from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path

import convert_lora

from .config import Config, read_json, write_json

_COMMON = re.compile(r"^(\d?(girls?|boys?)|\d\+?(girls|boys)|solo|looking at viewer|smile|blush|bangs|simple background|"
                     r"white background|breasts|open mouth|closed mouth|shirt|long sleeves|(long|short|\w+) hair|\w+ eyes|"
                     r"upper body|full body|standing|sitting|jacket|skirt|hair .*|holding|multiple views)$")


class Loras:
    def __init__(self, config: Config):
        self.config = config
        self.lock = threading.Lock()
        self.cache: dict[tuple, dict] = {}  # (path, size, date) -> what its header says
        self.notes: dict = read_json(config.data / "loras.json", {})  # by weights: alias, triggers, weight
        self.items: dict[str, dict] = {}

    def _examine(self, path: Path) -> dict:
        st = path.stat()
        key = (str(path), st.st_size, st.st_mtime_ns)
        if key not in self.cache:
            try:
                header, md, start = convert_lora.read_header(path)
                fmt = convert_lora.detect_format(header)
                own = md.get(convert_lora.SOURCE_KEY)
                tags, trigger = self._tags(md)
                self.cache[key] = {"format": fmt, "id": own or convert_lora.fingerprint(path, start), "bytes": st.st_size,
                                   "rank": md.get("ss_network_dim"), "tags": tags, "trigger": trigger,
                                   "title": md.get("modelspec.title") or md.get("ss_output_name") or "",
                                   "added": st.st_mtime}
            except (OSError, ValueError) as e:
                self.cache[key] = {"format": None, "id": f"bad:{path}", "bytes": st.st_size, "error": str(e)}
        return self.cache[key]

    @staticmethod
    def _tags(md: dict) -> tuple[list, str]:
        """The tags it was trained with, most used first, and the one that looks like its trigger word."""
        try:
            count: dict[str, int] = {}
            for folder in json.loads(md.get("ss_tag_frequency") or "{}").values():
                for tag, n in folder.items():
                    tag = tag.strip()
                    count[tag] = count.get(tag, 0) + int(n)
        except (ValueError, AttributeError, TypeError):
            return [], ""
        tags = sorted((t for t in count if t and len(t) < 60), key=lambda t: -count[t])
        most = count[tags[0]] if tags else 0
        rare = [t for t in tags if count[t] >= most * 0.85 and not _COMMON.match(t)]
        return tags[:24], rare[0] if rare else ""

    def scan(self) -> list[dict]:
        with self.lock:
            found: dict[str, dict] = {}
            seen: set[str] = set()  # a link may lead back to a folder above it
            for folder in self.config.lora_dirs():
                for root, dirs, names in os.walk(folder, followlinks=True):
                    real = os.path.realpath(root)
                    if real in seen:
                        dirs[:] = []
                        continue
                    seen.add(real)
                    dirs[:] = [d for d in dirs if not d.startswith(".")
                               and Path(root, d) != self.config.loras / convert_lora.CONVERTED_DIR]
                    for name in sorted(names):
                        path = Path(root, name)
                        if not name.endswith(".safetensors") or not path.is_file():
                            continue
                        info = self._examine(path)
                        if info["format"] is None:
                            continue
                        old = found.get(info["id"])
                        # the file the user put there names the LoRA; a copy in the engine's own format may stand beside it
                        if not old or (old["format"] == "sdcpp" and info["format"] != "sdcpp"):
                            found[info["id"]] = {**info, "path": str(path), "name": path.stem}
            self.items = found
        return self.list()

    def list(self) -> list[dict]:
        out = []
        for i in self.items.values():
            note = self.notes.get(i["id"], {})
            out.append({"id": i["id"], "name": i["name"], "alias": note.get("alias", ""), "format": i["format"],
                        "bytes": i["bytes"], "rank": i["rank"], "tags": i["tags"], "added": i["added"],
                        "trigger": note.get("trigger", i["trigger"]), "weight": note.get("weight", 1.0)})
        return sorted(out, key=lambda x: (x["alias"] or x["name"]).lower())

    def note(self, key: str, alias=None, trigger=None, weight=None) -> None:
        note = self.notes.setdefault(key, {})
        for name, value in (("alias", alias), ("trigger", trigger), ("weight", weight)):
            if value is not None:
                note[name] = value
        write_json(self.config.data / "loras.json", self.notes)

    def find(self, key: str) -> dict | None:
        """By id, or by the name in the settings of an older picture (also that of a converted copy)."""
        if key in self.items:
            return self.items[key]
        low = key.lower()
        for i in self.items.values():
            if low in (i["name"].lower(), self.notes.get(i["id"], {}).get("alias", "").lower(), i["title"].lower()):
                return i
        for folder in (self.config.loras, self.config.loras / convert_lora.CONVERTED_DIR):
            path = folder / f"{key}.safetensors"
            if os.sep not in key and path.is_file():
                return self.items.get(self._examine(path)["id"])
        return None

    def ready(self, item: dict) -> tuple[str, bool]:
        """(path for the engine, below its LoRA folder; whether it had to be converted now)."""
        with self.lock:
            home = str(self.config.loras)
            path, _, skipped = convert_lora.ensure(item["path"], home)
            if not os.path.realpath(path).startswith(os.path.realpath(home) + os.sep):
                # readable as it is, but elsewhere: the engine only looks in its folder, so give it a name there
                target = self.config.loras / convert_lora.CONVERTED_DIR / f"{item['id']}.safetensors"
                target.parent.mkdir(exist_ok=True)
                if not target.exists():
                    try:
                        os.link(path, target)
                    except OSError:
                        os.symlink(path, target)
                path = str(target)
            return os.path.relpath(path, home), skipped is not None
