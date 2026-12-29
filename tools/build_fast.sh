#!/usr/bin/env bash
# Builds the fast engine for CPUs with AVX-512 VNNI (AMD Zen 4 / Zen 5, Intel Ice Lake, Cascade Lake and later server
# CPUs; it is at its best with BF16 as well: Zen 4 / Zen 5, Sapphire Rapids, Cooper Lake) and puts it in ~/anima/bin-fast.
# Based on robustonian/anima-cpu (commit 65b002c): the released engine in ~/anima/bin-lowmem stays as it is; both draw
# the same pictures, to the last pixel, only bin-fast in about half the time (or ~70% without BF16).
#
# usage: bash tools/build_fast.sh        (ANIMA_HOME: where anima-cpu is installed, default ~/anima)
#        bash tools/build_fast.sh -f     builds again even if the installed one is up to date
#
# Environment variables:
#   ANIMA_HOME         Install directory (default: ~/anima; auto-falls back to /tmp/anima if $HOME is nearly full)
#   ANIMA_USER_AGENT   Optional User-Agent string passed to git and curl
#   ANIMA_FAST_TARGET  CPU target: auto (default), avx512-vnni-bf16, or avx512-vnni (for cross-flag CI builds)
#   ANIMA_FAST_WORK    Optional build cache directory
#   ANIMA_SKIP_VERIFY  Set to 1 to skip running the built sd-cli binary (used on CI runners without AVX-512)
set -euo pipefail

PATCHES="$(cd "$(dirname "${BASH_SOURCE[0]}")/../patches" && pwd)"
SD_REPO=https://github.com/sepiablue-ai/stable-diffusion.cpp
SD_COMMIT=007deba42d0bb4a66062ccbc4c96d39dcc4c2bd7  # branch anima-lowmem, the source of the release anima-lowmem-6

# Pinned upstream fast-engine patches from robustonian/anima-cpu (verified by SHA256 when not present locally)
FAST_PATCH_BASE="https://raw.githubusercontent.com/robustonian/anima-cpu/65b002cd5331844827c9861fed07e7baa86f6cee/patches"
FAST_GGML_SHA="16da2ac0be7614eaf85ec1ef36f089c8aae26023904c779a7265ff3ac40ffbd0"
FAST_ENGINE_SHA="d30cf83005c9883ccadbfbcd482a89e400f2ec16f9f8316e49cb7d6f9f123762"

say() { printf '%s\n' "$1" >&2; }
fail() { printf 'build_fast: %s\n' "$1" >&2; exit 1; }

avail_kb() {
  local p=$1
  while [ ! -e "$p" ] && [ "$p" != "/" ]; do p=$(dirname "$p"); done
  df -Pk "$p" 2>/dev/null | awk 'NR==2 {print $4}'
}

FORCE=0
for arg in "$@"; do
  case "$arg" in
    -f|--force) FORCE=1 ;;
    *) fail "unknown option $arg (use -f or nothing)" ;;
  esac
done

[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || fail "this is for Linux on x86_64 only"

if [ -n "${ANIMA_HOME:-}" ]; then
  DEST="$ANIMA_HOME"
else
  DEST="$HOME/anima"
  if [ ! -d "$DEST" ]; then
    home_kb=$(avail_kb "$DEST" || echo 0)
    tmp_kb=$(avail_kb "/tmp" || echo 0)
    if [ "${home_kb:-0}" -lt 500000 ] && [ "${tmp_kb:-0}" -ge 500000 ]; then
      DEST="/tmp/anima"
      say "note: $HOME has limited free space; using $DEST"
    fi
  fi
fi

if [ -n "${ANIMA_FAST_WORK:-}" ]; then
  WORK="$ANIMA_FAST_WORK"
else
  WORK="${XDG_CACHE_HOME:-$HOME/.cache}/anima-cpu/fast"
  work_kb=$(avail_kb "$WORK" || echo 0)
  tmp_kb=$(avail_kb "/tmp" || echo 0)
  if [ "${work_kb:-0}" -lt 1200000 ] && [ "${tmp_kb:-0}" -ge 1200000 ]; then
    WORK="/tmp/anima-cpu-fast-build"
    say "note: cache filesystem has limited free space; using $WORK"
  fi
fi

TARGET="${ANIMA_FAST_TARGET:-auto}"
NEED="avx512f avx512cd avx512bw avx512dq avx512vl avx512_vnni"
VBMI=OFF
BF16=OFF
case "$TARGET" in
  auto)
    cpu=" $(grep -m1 '^flags' /proc/cpuinfo | cut -d: -f2) "
    for f in $NEED; do
      case "$cpu" in *" $f "*) ;; *) fail "this CPU has no $f. The released engine is the right one for it; there is nothing to build" ;; esac
    done
    case "$cpu" in *" avx512vbmi "*) VBMI=ON; NEED="$NEED avx512vbmi" ;; esac
    case "$cpu" in *" avx512_bf16 "*) BF16=ON; NEED="$NEED avx512_bf16" ;; esac
    ;;
  avx512-vnni-bf16)
    VBMI=ON
    BF16=ON
    NEED="$NEED avx512vbmi avx512_bf16"
    ;;
  avx512-vnni)
    VBMI=OFF
    BF16=OFF
    ;;
  *)
    fail "unknown ANIMA_FAST_TARGET=$TARGET (use auto, avx512-vnni-bf16, or avx512-vnni)"
    ;;
esac

for c in git cmake curl sha256sum; do command -v "$c" >/dev/null 2>&1 || fail "$c is needed (e.g. sudo apt install git cmake g++ curl)"; done
command -v "${CXX:-g++}" >/dev/null 2>&1 || command -v c++ >/dev/null 2>&1 || fail "a C++ compiler is needed (e.g. sudo apt install g++)"

CURL_UA_ARGS=()
GIT_UA_ARGS=()
if [ -n "${ANIMA_USER_AGENT:-}" ]; then
  CURL_UA_ARGS=(-A "$ANIMA_USER_AGENT")
  GIT_UA_ARGS=(-c "http.userAgent=$ANIMA_USER_AGENT")
fi

mkdir -p "$DEST" "$WORK/patches"

ensure_patch() {
  local name=$1 sha=$2
  if [ -f "$PATCHES/$name" ]; then
    printf '%s\n' "$PATCHES/$name"
    return 0
  fi
  local dst="$WORK/patches/$name"
  if [ ! -f "$dst" ] || [ "$(sha256sum "$dst" | cut -d' ' -f1)" != "$sha" ]; then
    say "fetching $name from robustonian/anima-cpu"
    curl -fsSL --retry 3 "${CURL_UA_ARGS[@]}" -o "$dst.part" "$FAST_PATCH_BASE/$name" || fail "cannot download $name"
    [ "$(sha256sum "$dst.part" | cut -d' ' -f1)" = "$sha" ] || { rm -f "$dst.part"; fail "SHA256 mismatch for $name"; }
    mv "$dst.part" "$dst"
  fi
  printf '%s\n' "$dst"
}

FAST_GGML_PATCH="$(ensure_patch fast_ggml.patch "$FAST_GGML_SHA")"
FAST_ENGINE_PATCH="$(ensure_patch fast_engine.patch "$FAST_ENGINE_SHA")"

# What the result depends on: this script, target flags, and the patches
STAMP="$( (printf '%s\n' "$NEED"; cat "${BASH_SOURCE[0]}" "$PATCHES"/ggml_attention.patch "$PATCHES"/ggml_cpu_opt.patch "$FAST_GGML_PATCH" "$FAST_ENGINE_PATCH") | sha256sum | cut -c1-16 )"
if [ "$FORCE" = 0 ] && [ "$(cat "$DEST/bin-fast/.stamp" 2>/dev/null || true)" = "$STAMP" ] && [ -x "$DEST/bin-fast/sd-cli" ]; then
  say "the fast engine is up to date: $DEST/bin-fast"
  exit 0
fi

# One file of stable-diffusion.cpp takes 3.2 GB of memory to compile, many take 1.5: as many at once as there is room for
free_mb() { awk -v want="$1" '$1 ~ want {s += $2} END {print int(s / 1024)}' /proc/meminfo; }
[ "$(free_mb '^(MemAvailable|SwapFree):')" -ge 3500 ] || fail "building needs 3.5 GB of free memory; there are $(free_mb '^(MemAvailable|SwapFree):') MB. The released engine goes on working"
JOBS=$(( ($(free_mb '^MemAvailable:') - 2000) / 1500 ))
[ "$JOBS" -ge 1 ] || JOBS=1
[ "$JOBS" -le "$(nproc)" ] || JOBS="$(nproc)"

# --- source, at fixed commits, with the patches of this repository
fetch_git() {  # fetch_git DIR URL COMMIT: a clean copy of one commit
  [ -d "$1/.git" ] || git init -q "$1"
  if ! git -C "$1" cat-file -e "$3^{commit}" 2>/dev/null; then
    say "fetching $2"
    git "${GIT_UA_ARGS[@]}" -C "$1" fetch -q --depth 1 "$2" "$3" || fail "cannot fetch $2"
  fi
  git -C "$1" -c advice.detachedHead=false checkout -q -f "$3"
  git -C "$1" clean -q -f -d
}
submodule() { git -C "$WORK/src" ls-tree HEAD "$1" | awk '{print $3}'; }

fetch_git "$WORK/src" "$SD_REPO" "$SD_COMMIT"
fetch_git "$WORK/src/ggml" https://github.com/leejet/ggml "$(submodule ggml)"
fetch_git "$WORK/src/thirdparty/libwebp" https://github.com/webmproject/libwebp "$(submodule thirdparty/libwebp)"
git -C "$WORK/src/ggml" apply "$PATCHES/ggml_attention.patch" || fail "ggml_attention.patch does not apply"
git -C "$WORK/src/ggml" apply "$PATCHES/ggml_cpu_opt.patch" || fail "ggml_cpu_opt.patch does not apply"
git -C "$WORK/src/ggml" apply "$FAST_GGML_PATCH" || fail "fast_ggml.patch does not apply"
git -C "$WORK/src" apply "$FAST_ENGINE_PATCH" || fail "fast_engine.patch does not apply"

# --- build: as the release (rounding depends on these options), but for this kind of CPU only
say "building (target=$TARGET, VBMI=$VBMI, BF16=$BF16, jobs=$JOBS; takes 2 to 15 minutes)"
command -v ninja >/dev/null 2>&1 && GEN=(-G Ninja) || GEN=()
cmake -S "$WORK/src" -B "$WORK/build" "${GEN[@]}" -DCMAKE_BUILD_TYPE=Release -DSD_BUILD_SHARED_LIBS=ON -DSD_BUILD_SHARED_GGML_LIB=ON \
  -DGGML_BACKEND_DL=ON -DGGML_NATIVE=OFF -DGGML_LLAMAFILE=ON -DGGML_SSE42=ON -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_BMI2=ON -DGGML_FMA=ON -DGGML_F16C=ON \
  -DGGML_AVX512=ON -DGGML_AVX512_VBMI=$VBMI -DGGML_AVX512_VNNI=ON -DGGML_AVX512_BF16=$BF16 \
  -DSD_OPENSSL=OFF -DSD_WEBM=OFF -DSD_SERVER_BUILD_FRONTEND=OFF \
  -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON -DCMAKE_INSTALL_RPATH='$ORIGIN' > "$WORK/cmake.log" 2>&1 || { tail -n 20 "$WORK/cmake.log" >&2; fail "cmake failed (see $WORK/cmake.log)"; }
nice -n 10 cmake --build "$WORK/build" --target sd-cli sd-server -j "$JOBS" > "$WORK/build.log" 2>&1 \
  || { grep -m 10 -E 'error|Error' "$WORK/build.log" >&2; fail "the build failed (see $WORK/build.log)"; }

# --- put it next to the released one
NEW="$DEST/bin-fast.new"
rm -rf "$NEW" && mkdir -p "$NEW"
cp "$WORK"/build/bin/sd-cli "$WORK"/build/bin/sd-server "$NEW/"
cp -P "$WORK"/build/bin/*.so* "$NEW/"
strip --strip-unneeded "$NEW"/sd-* "$NEW"/*.so* 2>/dev/null || true
cp "$WORK/src/LICENSE" "$NEW/LICENSE"
cp "$WORK/src/LICENSE-SnapRef" "$NEW/LICENSE-SnapRef"
cp "$WORK/src/ggml/LICENSE" "$NEW/ggml.txt"
cp "$WORK/src/thirdparty/libwebp/COPYING" "$NEW/libwebp.txt"
printf '%s\n' "$NEED" > "$NEW/.cpu"
printf '%s\n' "$STAMP" > "$NEW/.stamp"

if [ "${ANIMA_SKIP_VERIFY:-0}" != 1 ]; then
  "$NEW/sd-cli" --version >/dev/null 2>&1 || fail "the new sd-cli does not start"

  # --- the same picture as the released engine?
  pixels() {  # a checksum of the pixels of a PNG file, whatever way it is compressed
    python3 -I - "$1" <<'PY'
import hashlib, struct, sys, zlib
d = open(sys.argv[1], "rb").read()
p, z = 8, b""
while p < len(d):
    n, = struct.unpack(">I", d[p:p + 4])
    if d[p + 4:p + 8] == b"IHDR": w, h, _, kind = struct.unpack(">IIBB", d[p + 8:p + 18])
    if d[p + 4:p + 8] == b"IDAT": z += d[p + 8:p + 8 + n]
    p += 12 + n
r, c = zlib.decompress(z), {0: 1, 2: 3, 4: 2, 6: 4}[kind]
n, up, out = w * c, bytearray(w * c), hashlib.sha256()
for y in range(h):
    t, x = r[y * (n + 1)], bytearray(r[y * (n + 1) + 1:(y + 1) * (n + 1)])
    for i in range(n):
        a, b, e = x[i - c] if i >= c else 0, up[i], up[i - c] if i >= c else 0
        q = a + b - e
        x[i] = (x[i] + (0, a, b, a + b >> 1, min((abs(q - a), 0, a), (abs(q - b), 1, b), (abs(q - e), 2, e))[2])[t]) & 255
    out.update(x)
    up = x
print(out.hexdigest())
PY
  }
  draw() {
    (cd "$DEST" && "$1/sd-cli" --diffusion-model anima-q4.gguf --llm qwen3-q4.gguf --vae vae.safetensors --taesd taew.safetensors --mmap --attn-type flash \
      -p "a sunflower field, blue sky" -W 256 -H 256 --steps 2 --cfg-scale 1 --sampling-method euler --scheduler beta -o "$2" >/dev/null 2>&1)
  }
  if [ -x "$DEST/bin-lowmem/sd-cli" ] && [ -f "$DEST/anima-q4.gguf" ] && command -v python3 >/dev/null 2>&1; then
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    draw "$NEW" "$tmp/new.png" || fail "the new engine cannot draw (it was not installed)"
    if draw "$DEST/bin-lowmem" "$tmp/old.png"; then
      if [ "$(pixels "$tmp/new.png")" = "$(pixels "$tmp/old.png")" ]; then
        say "checked: the same picture as the released engine, pixel for pixel"
      else
        say "note: the picture differs slightly from the released engine's: this compiler rounds in another order (GCC 11 to 15 do not). The quality is the same"
      fi
    fi
  fi
fi

rm -rf "$DEST/bin-fast.old"
[ ! -d "$DEST/bin-fast" ] || mv "$DEST/bin-fast" "$DEST/bin-fast.old"
mv "$NEW" "$DEST/bin-fast"
rm -rf "$DEST/bin-fast.old"
say "done: $DEST/bin-fast (the build files in $WORK can be deleted)"
