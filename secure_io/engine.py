"""Opt-in Linux adapter for anima-lowmem-9. The caller validates the request schema."""
import io
import os
from pathlib import Path
import subprocess
import tempfile

from PIL import Image


def clean_png(data, path):
    with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
        clean = image.convert("RGBA")
        clean.info.clear()
        clean.save(path, format="PNG")


def generate(request: dict) -> dict:
    """Use the trusted installation, never a model or executable path from the payload."""
    home = Path(os.environ.get("ANIMA_HOME", "~/anima")).expanduser().resolve()
    width, height = request["width"], request["height"]
    steps, seed, cfg = request["steps"], request["seed"], request["cfg"]
    fast = request.get("fast", False)
    refs = request.get("references", [])
    if not (
        request["model"] == "anima-q4" and request["sampler"] == "euler"
        and all(type(x) is int and 256 <= x <= 1536 and x % 16 == 0
                for x in (width, height))
        and 512 ** 2 <= width * height <= 1536 ** 2
        and type(seed) is int and 0 <= seed < 2 ** 63
        and type(steps) is int and 1 <= steps <= 50
        and type(cfg) in (int, float) and 0 <= cfg <= 20
        and type(fast) is bool and len(refs) <= 1
    ):
        raise ValueError("unsupported generation settings")

    # The backend writes PNGs by filename and may include prompts in their text chunks.
    with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="anima-") as directory:
        work = Path(directory)
        args = [
            home / "bin-lowmem/sd-cli", "--diffusion-model", home / "anima-q4.gguf",
            "--llm", home / "qwen3-q4.gguf", "--vae", home / "vae.safetensors",
            "--taesd", home / "taew.safetensors", "--mmap", "--attn-type", "flash",
            "--prompt-file", "positive", "--negative-prompt-file", "negative",
            "-W", str(width), "-H", str(height), "--steps", str(steps),
            "--cfg-scale", str(cfg), "--sampling-method", "euler", "--scheduler", "beta",
            "-t", "2", "-s", str(seed), "-o", "result.png",
        ]
        for field, name in (("prompt", "positive"), ("negative_prompt", "negative")):
            value = request.get(field, "")
            # The upstream LoRA parser can interpret paths embedded in prompt tags.
            if "\x00" in value or "<lora" in value.lower():
                raise ValueError("unsupported prompt")
            (work / name).write_bytes(value.encode("utf-8"))
        if fast:
            args.extend(["--fast", "--hires-upscalers-dir", home])
        if refs:
            clean_png(refs[0], work / "ref.png")
            args.extend(["-r", "ref.png", "--snapref", home / "snapref_v3.safetensors"])
        if "init_image" in request:
            clean_png(request["init_image"], work / "init.png")
            args.extend(["--init-img", "init.png"])
        # Never inherit SD_SNAPREF_CACHE, CLI transport streams, or diagnostic destinations.
        subprocess.run(
            args, cwd=work, check=True, timeout=1800, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env={"HOME": directory, "TMPDIR": directory, "PATH": os.defpath},
        )
        path = work / "result.png"
        if path.stat().st_size > 16 * 1024 ** 2:
            raise ValueError("oversize output")
        buffer = io.BytesIO()
        with Image.open(path, formats=["PNG"]) as image:
            if image.size != (width, height) or image.mode not in ("RGB", "RGBA"):
                raise ValueError("unexpected output")
            image.load()
            image.info.clear()
            image.save(buffer, format="PNG")
        return {"request_id": request["request_id"], "status": "ok",
                "images": [buffer.getvalue()], "seed": seed}
