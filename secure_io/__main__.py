import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
import time
import warnings

from PIL import Image

from .engine import generate
from .protocol import LIMIT, decode, encode, inspect, require, seal, unseal


def read(path):
    if path == "-":
        data = sys.stdin.buffer.read(LIMIT + 1)
    else:
        with open(path, "rb") as f:
            data = f.read(LIMIT + 1)
    require(len(data) <= LIMIT)
    return data


def emit(path, data):
    require(len(data) <= LIMIT)
    if path == "-":
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        return
    with tempfile.TemporaryDirectory(dir=Path(path).parent) as d:
        tmp = Path(d) / "output"
        tmp.write_bytes(data)
        tmp.chmod(0o600)
        os.link(tmp, path)


def validate(x, kind):
    require(type(x) is dict and re.fullmatch("[a-f0-9]{32}", x["request_id"]))
    if kind == 1:
        require(x.keys() <= {"request_id", "prompt", "negative_prompt", "model",
                "width", "height", "steps", "cfg", "sampler", "seed", "references",
                "init_image", "fast"})
        require(type(x["prompt"]) is str and x["prompt"].strip())
        require(type(x.get("negative_prompt", "")) is str)
        images = x.get("references", [])
        require(type(images) is list and len(images) <= 1)
        if "init_image" in x:
            images = images + [x["init_image"]]
    else:
        images = x["images"]
        require(type(images) is list and len(images) <= 4)
        require(x["status"] == ("ok" if images else "error"))
    pixels = 0
    for data in images:
        require(type(data) is bytes and len(data) <= 16 << 20)
        with Image.open(io.BytesIO(data), formats=["PNG"]) as im:
            require(max(im.size) <= 4096 and not im.is_animated)
            pixels += im.width * im.height
            require(pixels <= (28 if kind == 1 else 32) << 20)
            im.verify()


def unique(pairs):
    d = dict(pairs)
    require(len(d) == len(pairs))
    return d


def main():
    warnings.simplefilter("error")
    p = argparse.ArgumentParser()
    p.add_argument("action", choices="keygen encode encrypt pack inspect run decrypt decode".split())
    p.add_argument("-i", default="-")
    p.add_argument("-o", default="-")
    p.add_argument("--key")
    p.add_argument("--reference")
    p.add_argument("--init")
    p.add_argument("--seen-dir")
    a = p.parse_args()
    if a.action == "keygen":
        require(a.o != "-")
        emit(a.o, secrets.token_bytes(32))
        return 0
    if a.action not in ("inspect", "decode", "encode"):
        with open(a.key, "rb") as f:
            require(os.fstat(f.fileno()).st_mode & 0o077 == 0)
            key = f.read(33)
            require(len(key) == 32)
    data = read(a.i)
    code = 0
    if a.action == "inspect":
        data = f"unauthenticated ANIM v1 AES256GCM kind={inspect(data)[0]}\n".encode()
    elif a.action in ("encode", "pack", "encrypt"):
        if a.action != "encrypt":
            require(len(data) <= 256 << 10)
            x = json.loads(data.decode(), object_pairs_hook=unique)
            require(type(x) is dict and "request_id" not in x)
            x = dict(width=512, height=512, model="anima-q4", sampler="euler",
                     steps=4, seed=42, cfg=1, negative_prompt="") | x
            x["request_id"] = secrets.token_hex(16)
            if a.reference:
                x["references"] = [read(a.reference)]
            if a.init:
                x["init_image"] = read(a.init)
            data = encode(x)
        validate(decode(data), 1)
        require(encode(decode(data)) == data)
        if a.action != "encode":
            data = seal(key, 1, data)
    elif a.action == "run":
        request = decode(unseal(key, data, 1))
        validate(request, 1)
        if a.seen_dir:
            directory = Path(a.seen_dir)
            require(directory.stat().st_mode & 0o077 == 0)
            (directory / request["request_id"]).touch(mode=0o600, exist_ok=False)
        start = time.monotonic()
        try:
            result = generate(request)
            validate(result, 2)
        except Exception:
            code = 3
            result = dict(request_id=request["request_id"], status="error",
                          images=[], error="generation_failed")
        result["request_sha256"] = hashlib.sha256(data).hexdigest()
        result["duration_ms"] = int((time.monotonic() - start) * 1000)
        data = seal(key, 2, encode(result))
    elif a.action == "decrypt":
        kind = inspect(data)[0]
        data = unseal(key, data)
        validate(decode(data), kind)
    else:
        x = decode(data)
        validate(x, 2 if "status" in x else 1)
        require(a.o != "-" or not (x.get("images") or x.get("references") or x.get("init_image")))
        for name in ("images", "references"):
            for i, image in enumerate(x.pop(name, [])):
                emit(str(Path(a.o) / f"{name}-{i}.png"), image)
        if "init_image" in x:
            emit(str(Path(a.o) / "init.png"), x.pop("init_image"))
        data = json.dumps(x, ensure_ascii=False).encode()
        if a.o != "-":
            a.o = str(Path(a.o) / "metadata.json")
    emit(a.o, data)
    return code


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception:
        print("secure_io: operation rejected", file=sys.stderr)
        sys.exit(2)
