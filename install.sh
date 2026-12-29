#!/usr/bin/env bash
# anima-cpu installer: puts stable-diffusion.cpp's sd-cli and a minimal set of models in ~/anima.
# Safe to run any number of times: files already in place are not downloaded again, and an
# interrupted download resumes where it stopped. Every file is checked against its SHA256 and is
# not put in place unless it matches.
#
# usage: bash install.sh            (set ANIMA_HOME to install elsewhere; the default is ~/anima)
#        bash install.sh --snapref  also installs the SnapRef v3 adapter (764 MB), for drawing the character of a
#                                   reference picture without a LoRA. Once installed, later runs keep it.
#
# Environment variables:
#   ANIMA_HOME        Destination directory (default: ~/anima; auto-falls back to /tmp/anima if $HOME is nearly full)
#   ANIMA_USER_AGENT  Optional User-Agent string passed to curl
#   ANIMA_U24_MIRROR  Optional Ubuntu mirror base URL for GLIBC < 2.38 compatibility runtime
#
# Files found in assets/ next to this script are used instead of being downloaded (same SHA256 check).
set -euo pipefail

VERSION=1.2-gemini1  # fork of sepiablue-ai/anima-cpu v1.2 with Debian 12 / Gemini VM support

SNAPREF=0
for arg in "$@"; do
  case "$arg" in
    --snapref) SNAPREF=1 ;;
    *) printf 'anima-cpu install: unknown option %s (use --snapref or nothing)\n' "$arg" >&2; exit 1 ;;
  esac
done

fail() { printf 'anima-cpu install: %s\n' "$1" >&2; exit 1; }
say() { printf '%s\n' "$1" >&2; }

avail_kb() {
  local p=$1
  while [ ! -e "$p" ] && [ "$p" != "/" ]; do p=$(dirname "$p"); done
  df -Pk "$p" 2>/dev/null | awk 'NR==2 {print $4}'
}

if [ -n "${ANIMA_HOME:-}" ]; then
  DEST="$ANIMA_HOME"
else
  DEST="$HOME/anima"
  min_kb=2300000
  [ "$SNAPREF" = 1 ] && min_kb=3100000
  if [ ! -f "$DEST/anima-q4.gguf" ]; then
    home_kb=$(avail_kb "$DEST" || echo 0)
    tmp_kb=$(avail_kb "/tmp" || echo 0)
    if [ "${home_kb:-0}" -lt "$min_kb" ] && [ "${tmp_kb:-0}" -ge "$min_kb" ]; then
      DEST="/tmp/anima"
      say "note: $HOME has limited free space (${home_kb} KiB); using $DEST instead (set ANIMA_HOME to override)"
    fi
  fi
fi

[ -f "$DEST/snapref_v3.safetensors" ] && SNAPREF=1
ASSETS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/assets"

SNAPREF_MODEL='snapref_v3.safetensors|763737160|bb386052eb97e8339c26711c05d297fbd5e7e555dedf29ab2f01542b62bbc655|https://huggingface.co/0ppxnhximxr/snapref-v3/resolve/main/snapref_v3.safetensors'

# sd-cli: stable-diffusion.cpp master-1239-786ac39 with SnapRef (fork sepiablue-ai/stable-diffusion.cpp, branch
# anima-snapref, c449be7) and the patches in patches/, built with the CMake options of the upstream
# Linux release plus GGML_LLAMAFILE=ON.
# It goes to bin-lowmem/, so that a bin/ or bin-snapref/ of an earlier anima-cpu stays as it is.
SD_TAG=anima-lowmem-6
SD_URL=https://github.com/sepiablue-ai/stable-diffusion.cpp/releases/download/anima-lowmem-6/sd-anima-lowmem-6-bin-Linux-Ubuntu-24.04-x86_64.zip
SD_SHA=61e6c833daf84c85dbf9e83e41899e906694a30c6f69f4df82f9641427d72368

# saved as | bytes | SHA256 | URL
MODELS='
anima-q4.gguf|1384407168|709fceeec6b4f0eb155330c83fd2539406e86c01e431407276a1f31095484782|https://huggingface.co/vanes430/Anima-Turbo-V1.1-GGUF/resolve/main/anima-turbo-v1.1-Q4_K_M.gguf
qwen3-q4.gguf|383270080|7ba759e9ce54b7d059d19a64aa6f6365ac07cc522fdd33c34ccec4487f37b798|https://huggingface.co/mradermacher/Qwen3-0.6B-Base-GGUF/resolve/main/Qwen3-0.6B-Base.Q4_K_S.gguf
vae.safetensors|253806246|a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f|https://huggingface.co/Comfy-Org/Qwen-Image/resolve/main/split_files/vae/qwen_image_vae.safetensors
taew.safetensors|22642902|04766eac0221b5390b985ae3fdcca652cbb4b1e8b82b28ea7ff89dfad1b1a93f|https://raw.githubusercontent.com/madebyollin/taehv/0ad83bb8fdc48e9e94138704e939d500a3b43660/safetensors/taew2_1.safetensors
'

[ "$(uname -s)" = Linux ] || fail "this is for Linux only, not $(uname -s)"
[ "$(uname -m)" = x86_64 ] || fail "this is for x86_64 only, not $(uname -m)"
for c in curl sha256sum; do
  command -v "$c" >/dev/null 2>&1 || fail "$c is needed"
done
command -v unzip >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1 \
  || fail "unzip or python3 is needed to extract the zip"
grep -qw avx512f /proc/cpuinfo \
  || say "note: this CPU has no AVX-512. It works, but slower than with it."

CURL_UA_ARGS=()
if [ -n "${ANIMA_USER_AGENT:-}" ]; then
  CURL_UA_ARGS=(-A "$ANIMA_USER_AGENT")
fi

sha_of() { sha256sum "$1" | cut -d' ' -f1; }
size_of() { wc -c < "$1" | tr -d ' '; }

# fetch URL OUT SHA256 [BYTES]
# Uses OUT as is when it exists with the right size. Otherwise downloads into OUT.part
# (resuming a partial one), checks it, and only then moves it into place.
fetch() {
  local url=$1 out=$2 sha=$3 size=${4:-}
  if [ -f "$out" ]; then
    if [ -n "$size" ] && [ "$(size_of "$out")" = "$size" ]; then return 0; fi
    if [ -z "$size" ] && [ "$(sha_of "$out")" = "$sha" ]; then return 0; fi
    say "$out is damaged; downloading it again"
    rm -f "$out"
  fi
  if [ -n "$size" ] && [ -f "$out.part" ] && [ "$(size_of "$out.part")" = "$size" ]; then
    : # downloaded, but stopped before it was moved into place
  elif [ -f "$ASSETS/$out" ]; then
    say "using assets/$out"
    rm -f "$out.part"
    ln "$ASSETS/$out" "$out.part" 2>/dev/null || cp "$ASSETS/$out" "$out.part" || fail "cannot copy $ASSETS/$out"
  elif [ -z "$url" ]; then
    fail "$out has no download address yet; put it in $ASSETS/"
  else
    say "downloading: $out"
    curl -fL --retry 3 -C - "${CURL_UA_ARGS[@]}" -o "$out.part" "$url" \
      || fail "cannot download $url (run this again to resume)"
  fi
  if [ "$(sha_of "$out.part")" != "$sha" ]; then
    rm -f "$out.part"
    fail "SHA256 mismatch for $out (the damaged file was not installed). If it happens again, the file at the source may have changed"
  fi
  mv "$out.part" "$out"
}

# setup_u24_runtime BIN_DIR
# When the host has an older GLIBC/GLIBCXX (e.g. Debian 12 with GLIBC 2.36), fetches Ubuntu 24.04
# runtime libraries into $DEST/u24-runtime without sudo and wraps sd-cli/sd-server so that
# /proc/self/exe resolves inside bin-lowmem/ (required for ggml CPU backend dynamic loading).
setup_u24_runtime() {
  local bindir=$1
  local rtdir="$DEST/u24-runtime"
  local ld_src=""

  command -v python3 >/dev/null 2>&1 || fail "python3 is needed to set up Ubuntu 24.04 compatibility runtime"
  command -v dpkg-deb >/dev/null 2>&1 || fail "dpkg-deb is needed to extract Ubuntu 24.04 compatibility runtime"

  if [ ! -f "$rtdir/.ready" ]; then
    say "host GLIBC/GLIBCXX is older than Ubuntu 24.04; fetching user-space compatibility runtime..."
    local tmpdebs="$DEST/.u24-debs.tmp"
    rm -rf "$tmpdebs" "$rtdir.new"
    mkdir -p "$tmpdebs" "$rtdir.new"
    ANIMA_TMPDEBS="$tmpdebs" ANIMA_UA="${ANIMA_USER_AGENT:-}" ANIMA_MIRROR="${ANIMA_U24_MIRROR:-}" python3 - << 'PYEOF'
import os, re, subprocess, sys

tmpdebs = os.environ["ANIMA_TMPDEBS"]
ua = os.environ.get("ANIMA_UA", "")
custom = os.environ.get("ANIMA_MIRROR", "").strip()

mirrors = ([custom.rstrip("/") + "/"] if custom else []) + [
    "https://mirrors.kernel.org/ubuntu/",
    "http://archive.ubuntu.com/ubuntu/",
    "http://security.ubuntu.com/ubuntu/",
]

def curl_cmd(extra):
    cmd = ["curl", "-fsSL", "--retry", "3"]
    if ua:
        cmd += ["-A", ua]
    return cmd + extra

def fetch_text(url):
    return subprocess.check_output(curl_cmd([url]), stderr=subprocess.DEVNULL).decode("utf-8", errors="ignore")

working = None
for m in mirrors:
    try:
        fetch_text(m + "pool/main/g/glibc/")
        working = m
        break
    except Exception:
        continue

if not working:
    sys.stderr.write("anima-cpu install: could not reach any Ubuntu mirror for compatibility runtime\n")
    sys.exit(1)

targets = [
    ("pool/main/g/glibc/", r'href="(libc6_2\.39-[^"]+_amd64\.deb)"'),
    ("pool/main/g/gcc-14/", r'href="(libstdc[^"]+_amd64\.deb)"'),
    ("pool/main/g/gcc-14/", r'href="(libgcc-s1_[^"]+_amd64\.deb)"'),
    ("pool/main/g/gcc-14/", r'href="(libgomp1_[^"]+_amd64\.deb)"'),
]

cache = {}
for rel, pat in targets:
    base = working + rel
    if base not in cache:
        cache[base] = fetch_text(base)
    matches = sorted(set(re.findall(pat, cache[base])))
    if not matches:
        sys.stderr.write(f"anima-cpu install: package matching {pat} not found at {base}\n")
        sys.exit(1)
    fname = matches[-1]
    url = base + fname
    dst = os.path.join(tmpdebs, fname.replace("%2b", "+").replace("%2B", "+"))
    sys.stderr.write(f"downloading compat runtime: {os.path.basename(dst)}\n")
    subprocess.check_call(curl_cmd(["-o", dst, url]))
PYEOF
    for f in "$tmpdebs"/*.deb; do
      dpkg-deb -x "$f" "$rtdir.new"
    done
    rm -rf "$tmpdebs"
    printf 'u24-noble\n' > "$rtdir.new/.ready"
    rm -rf "$rtdir" && mv "$rtdir.new" "$rtdir"
  fi

  ld_src=$(find "$rtdir" -name "ld-linux-x86-64.so.2" 2>/dev/null | head -n 1 || true)
  [ -n "$ld_src" ] || fail "ld-linux-x86-64.so.2 not found in $rtdir"

  cp "$ld_src" "$bindir/ld-linux-x86-64.so.2"
  chmod +x "$bindir/ld-linux-x86-64.so.2"

  local tool
  for tool in sd-cli sd-server; do
    if [ -x "$bindir/$tool" ] && [ ! -f "$bindir/$tool.real" ]; then
      mv "$bindir/$tool" "$bindir/$tool.real"
      cat > "$bindir/$tool" << WRAPEOF
#!/bin/sh
DIR=\$(CDPATH= cd -- "\$(dirname -- "\$0")" && pwd)
exec "\$DIR/ld-linux-x86-64.so.2" \\
  --library-path "\$DIR:\$DIR/../u24-runtime/usr/lib/x86_64-linux-gnu:\$DIR/../u24-runtime/lib/x86_64-linux-gnu" \\
  "\$DIR/$tool.real" "\$@"
WRAPEOF
      chmod +x "$bindir/$tool"
    fi
  done
}

mkdir -p "$DEST/loras" "$DEST/outputs"
cd "$DEST"

# --- stable-diffusion.cpp (extracted into bin-lowmem/) ---
if [ "$(cat bin-lowmem/.sd-tag 2>/dev/null || true)" != "$SD_TAG" ] || [ ! -x bin-lowmem/sd-cli ]; then
  fetch "$SD_URL" sd-lowmem.zip "$SD_SHA"
  rm -rf bin-lowmem.new
  if command -v unzip >/dev/null 2>&1; then
    unzip -q -o sd-lowmem.zip -d bin-lowmem.new
  else
    python3 -m zipfile -e sd-lowmem.zip bin-lowmem.new
  fi
  chmod +x bin-lowmem.new/sd-cli bin-lowmem.new/sd-server bin-lowmem.new/*.so* 2>/dev/null || true
  if started=$(bin-lowmem.new/sd-cli --version 2>&1); then
    :
  else
    case "$started" in
      *GLIBC_*|*GLIBCXX_*)
        setup_u24_runtime "$DEST/bin-lowmem.new"
        started=$(bin-lowmem.new/sd-cli --version 2>&1) || { rm -rf bin-lowmem.new; fail "sd-cli does not start even with compatibility runtime: $started"; }
        ;;
      *)
        missing=$(ldd bin-lowmem.new/sd-cli 2>/dev/null | awk '/not found/ {print $1}' | tr '\n' ' ' | sed 's/ $//' || true)
        rm -rf bin-lowmem.new
        if [ -n "$missing" ]; then
          case "$missing" in
            *libgomp*) fail "sd-cli needs $missing, which is missing. Install it (e.g. sudo apt install libgomp1), then run this again" ;;
            *) fail "sd-cli needs libraries that are missing: $missing" ;;
          esac
        fi
        fail "sd-cli does not start: $started"
        ;;
    esac
  fi
  printf '%s\n' "$SD_TAG" > bin-lowmem.new/.sd-tag
  rm -rf bin-lowmem && mv bin-lowmem.new bin-lowmem && rm -f sd-lowmem.zip
  say "sd-cli: $started"
fi

# --- models ---
printf '%s\n' "$MODELS" | while IFS='|' read -r name size sha url; do
  [ -n "$name" ] || continue
  fetch "$url" "$name" "$sha" "$size"
done

# --- SnapRef (only with --snapref, or when it was installed before) ---
if [ "$SNAPREF" = 1 ]; then
  printf '%s\n' "$SNAPREF_MODEL" | while IFS='|' read -r name size sha url; do
    fetch "$url" "$name" "$sha" "$size"
  done
fi

# --- what SnapRef read from the reference pictures (refs/cache, about 220 MB each): keep the 5 used last ---
if [ -d refs/cache ]; then
  find refs/cache -maxdepth 1 -type f -name '*.snapref.tmp*' -mmin +60 -delete || true  # left by an interrupted save
  { ls -tu refs/cache/*.snapref 2>/dev/null || true; } | tail -n +6 | while IFS= read -r old; do
    rm -f -- "$old" && say "removed $old (not used lately; it is made again when needed)"
  done
fi

say "anima-cpu v$VERSION, done: $DEST"
ls -lh "$DEST"/*.gguf "$DEST"/*.safetensors "$DEST"/bin-lowmem/sd-cli >&2
exit 0
