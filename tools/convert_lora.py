#!/usr/bin/env python3
"""Convert an Anima LoRA (sd-scripts or ComfyUI format) to the format stable-diffusion.cpp reads.

Supports both sd-scripts keys (lora_unet_* / lora_te_* with lora_down/lora_up) and ComfyUI keys
(diffusion_model.blocks.* / text_encoders.qwen3_06b.transformer.model.layers.* with lora_A/lora_B).
Only the key names are rewritten; tensor data is copied as is (no requantization).
The alpha tensors are kept. Dropping the text encoder (TE) part changes the character.

usage: python3 convert_lora.py input.safetensors output.safetensors
       python3 convert_lora.py --auto input.safetensors [lora_dir]
           Prints the path of a file sd.cpp can read, converting only when that is needed: the input itself when it
           is in that format already, a copy converted earlier when there is one, and otherwise a new one in
           lora_dir/converted/ (lora_dir: ~/anima/loras, or $ANIMA_HOME/loras).
needs: the Python standard library only
"""
import hashlib, json, os, re, struct, sys

# sd-scripts module name -> sd.cpp module name
UNET_MODS = {
    "self_attn_q_proj": "self_attn.q_proj",
    "self_attn_k_proj": "self_attn.k_proj",
    "self_attn_v_proj": "self_attn.v_proj",
    "self_attn_output_proj": "self_attn.output_proj",
    "cross_attn_q_proj": "cross_attn.q_proj",
    "cross_attn_k_proj": "cross_attn.k_proj",
    "cross_attn_v_proj": "cross_attn.v_proj",
    "cross_attn_output_proj": "cross_attn.output_proj",
    "mlp_layer1": "mlp.layer1",
    "mlp_layer2": "mlp.layer2",
}
TE_MODS = {
    "self_attn_q_proj": "self_attn.q_proj",
    "self_attn_k_proj": "self_attn.k_proj",
    "self_attn_v_proj": "self_attn.v_proj",
    "self_attn_o_proj": "self_attn.o_proj",
    "mlp_gate_proj": "mlp.gate_proj",
    "mlp_up_proj": "mlp.up_proj",
    "mlp_down_proj": "mlp.down_proj",
}
UNET_SDCPP_MODS = set(UNET_MODS.values())
TE_SDCPP_MODS = set(TE_MODS.values())
SUFFIX = re.compile(r"\.(lora_down|lora_up|lora_A|lora_B)\.weight$|\.alpha$")
SUFFIX_MAP = {
    ".lora_A.weight": ".lora_down.weight",
    ".lora_B.weight": ".lora_up.weight",
}
SOURCE_KEY = "anima_cpu.source"  # metadata of a converted file: the fingerprint of the file it was made from
CONVERTED_DIR = "converted"

def convert_key(k):
    m = SUFFIX.search(k)
    if not m:
        return None
    suffix = SUFFIX_MAP.get(m.group(0), m.group(0))
    core = k[: m.start()]
    u = re.match(r"lora_unet_blocks_(\d+)_(.+)$", core)
    if u and u.group(2) in UNET_MODS:
        return f"diffusion_model.blocks.{u.group(1)}.{UNET_MODS[u.group(2)]}{suffix}"
    u = re.match(r"diffusion_model\.blocks\.(\d+)\.(.+)$", core)
    if u and u.group(2) in UNET_SDCPP_MODS:
        return f"diffusion_model.blocks.{u.group(1)}.{u.group(2)}{suffix}"
    t = re.match(r"lora_te_(?:text_model_encoder_|model_)?layers_(\d+)_(.+)$", core)
    if t and t.group(2) in TE_MODS:
        return f"text_encoders.llm.model.layers.{t.group(1)}.{TE_MODS[t.group(2)]}{suffix}"
    t = re.match(r"text_encoders\.(?:qwen3_06b\.transformer\.|llm\.)model\.layers\.(\d+)\.(.+)$", core)
    if t and t.group(2) in TE_SDCPP_MODS:
        return f"text_encoders.llm.model.layers.{t.group(1)}.{t.group(2)}{suffix}"
    return None

def read_header(path):
    """Return (tensors, metadata, where the tensor data starts). Raises ValueError when it is not safetensors."""
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        head = f.read(8)
        n = struct.unpack("<Q", head)[0] if len(head) == 8 else 0
        if not 2 <= n <= min(size - 8, 100 << 20):
            raise ValueError("not a safetensors file")
        try:
            header = json.loads(f.read(n))
        except ValueError:
            raise ValueError("not a safetensors file") from None
    if not isinstance(header, dict):
        raise ValueError("not a safetensors file")
    meta = header.pop("__metadata__", None) or {}
    return header, meta, 8 + n

def detect_format(keys):
    """'sdcpp' (readable as is), 'sd-scripts' or 'comfyui' (to convert), or None (not an Anima LoRA this script knows)."""
    keys = list(keys)
    known = [(k, convert_key(k)) for k in keys]
    if not any(nk for _, nk in known):
        return None
    if all(nk is None or nk == k for k, nk in known):
        return "sdcpp"
    return "sd-scripts" if any(k.startswith(("lora_unet_", "lora_te_")) for k in keys) else "comfyui"

def fingerprint(path, data_start=None):
    """Identify a LoRA by its weights: the same before and after a conversion, whatever the file is called."""
    if data_start is None:
        data_start = read_header(path)[2]
    length = os.path.getsize(path) - data_start
    h = hashlib.blake2b(str(length).encode(), digest_size=10)
    with open(path, "rb") as f:
        for i in range(17):
            f.seek(data_start + max(0, length - 4096) * i // 16)
            h.update(f.read(4096))
    return h.hexdigest()

def _copy(fin, fout, start, length):
    """Copy a byte range without holding it in memory; the kernel does it (or shares the blocks) where it can."""
    fout.flush()
    while length and hasattr(os, "copy_file_range"):
        try:
            n = os.copy_file_range(fin.fileno(), fout.fileno(), length, start)
        except OSError:
            break
        if n <= 0:
            break
        start, length = start + n, length - n
    fout.seek(0, os.SEEK_END)
    fin.seek(start)
    while length:
        chunk = fin.read(min(length, 4 << 20))
        if not chunk:
            raise ValueError("the file is cut short")
        fout.write(chunk)
        length -= len(chunk)

def convert(src, dst):
    """Convert src to dst (put in place only when complete). Returns (DiT tensors, TE tensors, skipped keys)."""
    header, meta, data_start = read_header(src)
    out, skipped, ranges, offset = {}, [], [], 0
    for k, info in header.items():
        nk = convert_key(k)
        if nk is None:
            skipped.append(k)
            continue
        a, b = info["data_offsets"]
        out[nk] = {"dtype": info["dtype"], "shape": info["shape"], "data_offsets": [offset, offset + b - a]}
        offset += b - a
        if ranges and ranges[-1][1] == a:
            ranges[-1][1] = b  # neighbours are copied in one go
        else:
            ranges.append([a, b])
    if not out:
        raise ValueError("no Anima LoRA tensors in it")
    n_dit = sum(k.startswith("diffusion_model.") for k in out)
    n_te = len(out) - n_dit
    out["__metadata__"] = {**meta, SOURCE_KEY: fingerprint(src, data_start)}
    hj = json.dumps(out).encode()
    hj += b" " * (-(8 + len(hj)) % 8)  # pad so the data starts on an 8-byte boundary, as the safetensors library does
    tmp = f"{dst}.{os.getpid()}.part"
    try:
        with open(src, "rb") as fin, open(tmp, "wb") as fout:
            fout.write(struct.pack("<Q", len(hj)) + hj)
            for a, b in ranges:
                _copy(fin, fout, data_start + a, b - a)
        if os.path.getsize(tmp) != 8 + len(hj) + offset:
            raise ValueError("the file is cut short")
        os.replace(tmp, dst)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return n_dit, n_te, skipped

def find_converted(fp, lora_dir):
    """A file in lora_dir (or its converted/) that sd.cpp reads and that holds the weights with this fingerprint."""
    for d in (os.path.join(lora_dir, CONVERTED_DIR), lora_dir):
        try:
            names = sorted(n for n in os.listdir(d) if n.endswith(".safetensors"))
        except OSError:
            continue
        for name in names:
            path = os.path.join(d, name)
            try:
                header, meta, start = read_header(path)
                if detect_format(header) == "sdcpp" and fp in (meta.get(SOURCE_KEY), fingerprint(path, start)):
                    return path
            except (OSError, ValueError):
                continue
    return None

def ensure(src, lora_dir):
    """Return (path sd.cpp can read, format of src, skipped keys or None when nothing had to be converted)."""
    header, _, start = read_header(src)
    fmt = detect_format(header)
    if fmt is None:
        raise ValueError("not an Anima LoRA in a format this script knows (sd-scripts, ComfyUI or sd.cpp)")
    if fmt == "sdcpp":
        return src, fmt, None
    done = find_converted(fingerprint(src, start), lora_dir)
    if done:
        return done, fmt, None
    out_dir = os.path.join(lora_dir, CONVERTED_DIR)
    os.makedirs(out_dir, exist_ok=True)
    dst = os.path.join(out_dir, os.path.basename(src))  # another LoRA of the same name, or an older version, is replaced
    return dst, fmt, convert(src, dst)[2]

def main(argv):
    try:
        if len(argv) in (2, 3) and argv[0] == "--auto":
            home = os.environ.get("ANIMA_HOME") or os.path.expanduser("~/anima")
            path, fmt, skipped = ensure(argv[1], argv[2] if len(argv) == 3 else os.path.join(home, "loras"))
            what = "no conversion needed" if skipped is None else f"converted from {fmt}, skipped {len(skipped)}"
            print(what, file=sys.stderr)
            for k in (skipped or [])[:20]:
                print("  skipped:", k, file=sys.stderr)
            print(path)
        elif len(argv) == 2 and not argv[0].startswith("-"):
            n_dit, n_te, skipped = convert(*argv)
            print(f"converted {n_dit + n_te} tensors (DiT {n_dit} + TE {n_te}), skipped {len(skipped)}")
            for k in skipped[:20]:
                print("  skipped:", k)
        else:
            sys.exit(__doc__)
    except (OSError, ValueError) as e:
        sys.exit(f"convert_lora: {e}")

if __name__ == "__main__":
    main(sys.argv[1:])
