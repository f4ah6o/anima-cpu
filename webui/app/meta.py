"""Reads and writes the generation settings inside picture files, without decoding the pictures.

Written: PNG text chunks "parameters" (the form AUTOMATIC1111 and most viewers know) and "anima-cpu" (all settings, as
JSON). Read: those, sd.cpp's own ("dgl"), and ComfyUI's ("prompt"), so that pictures from elsewhere are searchable too.
"""
from __future__ import annotations

import json
import re
import struct
import zlib

PNG = b"\x89PNG\r\n\x1a\n"
OWN = "anima-cpu"
_LORA = re.compile(r"<lora:([^:<>]+)(?::([-\d.]+))?[^<>]*>")


# --- containers ---
def png_chunks(f):
    """Yield (type, data) up to the picture data, which is skipped."""
    f.seek(8)
    while True:
        head = f.read(8)
        if len(head) < 8:
            return
        length, kind = struct.unpack(">I4s", head)
        if kind in (b"IDAT", b"IEND"):
            return
        if length > 64 << 20:
            return
        yield kind, f.read(length)
        f.read(4)


def _png_text(kind: bytes, data: bytes):
    key, _, rest = data.partition(b"\0")
    try:
        if kind == b"tEXt":
            return key.decode("latin-1"), rest.decode("latin-1")
        if kind == b"zTXt":
            return key.decode("latin-1"), zlib.decompress(rest[1:]).decode("latin-1")
        packed, rest = rest[0], rest[2:]
        _, _, rest = rest.partition(b"\0")
        _, _, rest = rest.partition(b"\0")
        return key.decode("latin-1"), (zlib.decompress(rest) if packed else rest).decode("utf-8", "replace")
    except (IndexError, zlib.error, UnicodeDecodeError):
        return None


def _exif_text(data: bytes) -> dict:
    """The UserComment of an EXIF block, where JPEG and WebP files keep the same text."""
    for tag, enc in ((b"UNICODE\0", None), (b"ASCII\0\0\0", "utf-8")):
        at = data.find(tag)
        if at >= 0:
            raw = data[at + 8:]
            if enc is None:
                enc = "utf-16-be" if data[:16].find(b"MM\0*") >= 0 or raw[:1] == b"\0" else "utf-16-le"
            text = raw.decode(enc, "replace").split("\0")[0].strip()
            if text:
                return {"parameters": text}
    return {}


def read(path) -> dict:
    """{'w', 'h', 'text': {key: text}} of a PNG, JPEG or WebP file. Raises ValueError for anything else."""
    with open(path, "rb") as f:
        head = f.read(32)
        if head[:8] == PNG:
            w, h = struct.unpack(">II", head[16:24])
            text = {}
            for kind, data in png_chunks(f):
                if kind in (b"tEXt", b"zTXt", b"iTXt"):
                    pair = _png_text(kind, data)
                    if pair:
                        text[pair[0]] = pair[1]
            return {"w": w, "h": h, "text": text}
        if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
            return _webp(f)
        if head[:2] == b"\xff\xd8":
            return _jpeg(f)
    raise ValueError("not a PNG, JPEG or WebP picture")


def _webp(f) -> dict:
    f.seek(12)
    w = h = 0
    text = {}
    while True:
        head = f.read(8)
        if len(head) < 8:
            break
        kind, size = head[:4], struct.unpack("<I", head[4:])[0]
        if kind == b"EXIF":
            text = _exif_text(f.read(size))
            f.seek(size & 1, 1)
            continue
        data = f.read(min(size, 16))
        if kind == b"VP8X" and len(data) >= 10:
            w, h = 1 + int.from_bytes(data[4:7], "little"), 1 + int.from_bytes(data[7:10], "little")
        elif kind == b"VP8 " and not w and len(data) >= 10:
            w, h = (v & 0x3FFF for v in struct.unpack("<HH", data[6:10]))
        elif kind == b"VP8L" and not w and len(data) >= 5:
            bits = int.from_bytes(data[1:5], "little")
            w, h = (bits & 0x3FFF) + 1, (bits >> 14 & 0x3FFF) + 1
        f.seek(size - len(data) + (size & 1), 1)
    if not w:
        raise ValueError("damaged WebP")
    return {"w": w, "h": h, "text": text}


def _jpeg(f) -> dict:
    f.seek(2)
    text = {}
    while True:
        head = f.read(4)
        if len(head) < 4 or head[0] != 0xFF:
            raise ValueError("damaged JPEG")
        kind, size = head[1], struct.unpack(">H", head[2:])[0] - 2
        data = f.read(size)
        if kind == 0xE1 and data[:4] == b"Exif":
            text = _exif_text(data) or text
        elif 0xC0 <= kind <= 0xCF and kind not in (0xC4, 0xC8, 0xCC):
            h, w = struct.unpack(">HH", data[1:5])
            return {"w": w, "h": h, "text": text}


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png_with_text(png: bytes, text: dict[str, str]) -> bytes:
    """The same picture with only these texts in it (none: a clean copy)."""
    if png[:8] != PNG:
        raise ValueError("not a PNG")
    out, at = [PNG], 8
    while at + 8 <= len(png):
        length, kind = struct.unpack(">I4s", png[at:at + 8])
        end = at + 12 + length
        if kind not in (b"tEXt", b"zTXt", b"iTXt", b"eXIf", b"tIME"):
            out.append(png[at:end])
        if kind == b"IHDR":
            for key, value in text.items():
                out.append(_chunk(b"iTXt", key.encode("latin-1") + b"\0\0\0\0\0" + value.encode()))
        at = end
    return b"".join(out)


def average_color(png: bytes) -> str:
    """The colour of a 1x1 PNG, as six hex digits."""
    data = b""
    at = 8
    channels = 3
    while at + 8 <= len(png):
        length, kind = struct.unpack(">I4s", png[at:at + 8])
        if kind == b"IHDR":
            channels = {0: 1, 2: 3, 4: 2, 6: 4}[png[at + 17]]
        elif kind == b"IDAT":
            data += png[at + 8:at + 8 + length]
        at += 12 + length
    px = zlib.decompress(data)[1:1 + channels]
    return (px[:3] if channels > 2 else px[:1] * 3).hex()


# --- meaning ---
def _number(value, kind=float):
    try:
        return kind(float(value))
    except (TypeError, ValueError, OverflowError):
        return None


def to_a1111(p: dict, model: str, version: str) -> str:
    prompt = p.get("prompt", "") + "".join(f" <lora:{x['name']}:{x['weight']:g}>" for x in p.get("loras", []))
    parts = [prompt]
    if p.get("negative"):
        parts.append(f"Negative prompt: {p['negative']}")
    line = [f"Steps: {p['steps']}", f"Sampler: {p['sampler']}", f"Schedule type: {p['scheduler']}",
            f"CFG scale: {p['cfg']:g}", f"Seed: {p['seed']}", f"Size: {p['width']}x{p['height']}",
            f"Model: {re.sub(r'[.](gguf|safetensors)$', '', model)}"]
    if p.get("init"):
        line.append(f"Denoising strength: {p['init_strength']:g}")
    line.append(f"Version: anima-cpu v{version}")
    return "\n".join([*parts, ", ".join(line)])


def _from_a1111(text: str) -> dict:
    out: dict = {}
    body, _, tail = text.rpartition("\n")
    fields = dict(re.findall(r'\s*([A-Za-z][\w /-]*):\s*("(?:\\.|[^"\\])*"|[^,]*)(?:,|$)', tail))
    if not {"Steps", "Seed", "CFG scale"} & set(fields):
        body, fields = text, {}
    prompt, _, negative = body.partition("Negative prompt:")
    out["prompt"], out["negative"] = prompt.strip(), negative.strip()
    out["steps"] = _number(fields.get("Steps"), int)
    out["seed"] = _number(fields.get("Seed"), int)
    out["cfg"] = _number(fields.get("CFG scale"))
    out["sampler"] = fields.get("Sampler", "").strip().lower().replace(" a", "_a").replace(" ", "_")
    out["scheduler"] = fields.get("Schedule type", "").strip().lower().replace(" ", "_")
    out["model"] = re.sub(r"\.(gguf|safetensors|ckpt)$", "", fields.get("Model", "").strip())
    m = re.match(r"(\d+)x(\d+)", fields.get("Size", ""))
    if m:
        out["width"], out["height"] = int(m.group(1)), int(m.group(2))
    return out


def _from_dgl(source: str) -> dict:
    """The settings in the script that sd-cli leaves in its pictures; its own "parameters" lacks most of them."""
    head = source.split("fn ", 1)[0]
    got = dict(re.findall(r"^\s*(\w+) = (.+)$", head, re.M))

    def value(key):
        try:
            return json.loads(got[key])
        except (KeyError, ValueError):
            return None
    out = {"prompt": value("prompt"), "negative": value("negative_prompt"), "steps": value("steps"),
           "seed": value("seed"), "cfg": value("cfg_scale"), "sampler": value("method"),
           "scheduler": value("scheduler"), "width": value("hires_target_width") or value("width"),
           "height": value("hires_target_height") or value("height")}
    if value("model_path"):
        out["model"] = re.sub(r"^.*/|\.(gguf|safetensors)$", "", value("model_path"))
    names = dict(re.findall(r'(lora_\d+) = load_lora\("([^"]+)"\)', source))
    weights = dict(re.findall(r"apply_lora\(\w+, (lora_\d+), weight = ([-\d.]+)", source))
    out["loras"] = [{"name": re.sub(r"^.*/|\.\w+$", "", path), "weight": round(float(weights.get(n, 1)), 3)}
                    for n, path in names.items()]
    if out["prompt"]:
        out["prompt"] = re.sub(r"(,\s*)+,", ",", out["prompt"]).strip(" ,")
    if "snapref_path" in source:
        out["ref"] = "?"
    return {k: v for k, v in out.items() if v not in (None, "")}


def _from_comfyui(text: str) -> dict:
    """Follow the wires of a ComfyUI graph from its sampler to the prompt; good enough for the usual graphs."""
    try:
        graph = json.loads(text.replace("NaN", "null"))
    except ValueError:
        return {}
    if not isinstance(graph, dict):
        return {}
    nodes = {str(k): v for k, v in graph.items() if isinstance(v, dict) and isinstance(v.get("inputs"), dict)}

    def find(ref, want, depth=0):
        if not isinstance(ref, list) or not ref or depth > 12:
            return None
        node = nodes.get(str(ref[0]))
        if not node:
            return None
        got = want(node)
        if got is not None:
            return got
        for v in node["inputs"].values():
            got = find(v, want, depth + 1)
            if got is not None:
                return got
        return None

    def words(node):
        for key in ("text", "text_g", "string", "value", "prompt"):
            v = node["inputs"].get(key)
            if isinstance(v, str) and v.strip():
                return v
        return None

    out: dict = {}
    for node in nodes.values():
        i = node["inputs"]
        kind = node.get("class_type", "")
        if "positive" in i and "KSampler" in kind:
            out["prompt"] = find(i["positive"], words) or ""
            out["negative"] = find(i.get("negative"), words) or ""
            for ours, theirs in (("steps", "steps"), ("cfg", "cfg"), ("sampler", "sampler_name"),
                                 ("scheduler", "scheduler"), ("seed", "seed"), ("seed", "noise_seed")):
                if isinstance(i.get(theirs), (int, float, str)):
                    out[ours] = i[theirs]
        for key in ("ckpt_name", "unet_name"):
            if isinstance(i.get(key), str):
                out["model"] = re.sub(r"^.*[/\\]|\.\w+$", "", i[key])
        if isinstance(i.get("lora_name"), str):
            out.setdefault("loras", []).append({"name": re.sub(r"^.*[/\\]|\.\w+$", "", i["lora_name"]),
                                                "weight": _number(i.get("strength_model")) or 1.0})
    if "prompt" not in out:
        texts = [t for t in map(words, nodes.values()) if t]
        if texts:
            out["prompt"] = max(texts, key=len)
    return out


def settings(info: dict) -> dict:
    """What is known about how a picture was made: our own names, whichever tool wrote it. 'own' marks a full set."""
    text = info["text"]
    if OWN in text:
        try:
            own = json.loads(text[OWN])
            if isinstance(own, dict):
                return {**own, "own": True}
        except ValueError:
            pass
    out = {}
    if "parameters" in text:
        out = _from_a1111(text["parameters"])
    if "dgl" in text:
        out.update(_from_dgl(text["dgl"]))
    elif "prompt" in text and not out.get("prompt"):
        out = _from_comfyui(text["prompt"]) or out
    if not out.get("prompt"):
        for key in ("Description", "Comment", "Title"):
            if text.get(key):
                out["prompt"] = text[key][:4000]
                break
    if out.get("prompt") and not out.get("loras"):
        out["loras"] = [{"name": n, "weight": _number(w) or 1.0} for n, w in _LORA.findall(out["prompt"])]
    if out.get("prompt"):
        out["prompt"] = _LORA.sub("", out["prompt"]).strip(" ,\n")
    return {k: v for k, v in out.items() if v not in (None, "", [])}
