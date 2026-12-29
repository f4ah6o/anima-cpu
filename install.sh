#!/usr/bin/env bash
# anima-cpu installer: puts stable-diffusion.cpp's sd-cli and a minimal set of models in ~/anima.
# Safe to run any number of times: files already in place are not downloaded again, and an
# interrupted download resumes where it stopped. Every file is checked against its SHA256 and is
# not put in place unless it matches.
#
# usage: bash install.sh            (set ANIMA_HOME to install elsewhere; the default is ~/anima)
#        bash install.sh --fast     also installs prebuilt AVX-512 VNNI (+ BF16) fast engine into bin-fast/ when available
#        bash install.sh --snapref  also installs the SnapRef v3 adapter (764 MB), for drawing the character of a
#                                   reference picture without a LoRA. Once installed, later runs keep it.
#
# Environment variables:
#   ANIMA_HOME        Destination directory (default: ~/anima; auto-falls back to /tmp/anima if $HOME is nearly full)
#   ANIMA_USER_AGENT  Optional User-Agent string passed to curl
#   ANIMA_U24_MIRROR  Optional Ubuntu mirror base URL for GLIBC < 2.38 compatibility runtime
#   ANIMA_JOBS        Parallel connections for large-file Range downloads (default: 6; set 1 to disable Range splitting)
#   ANIMA_FAST_TAG    GitHub Release tag for prebuilt bin-fast (default: anima-fast-1)
#   ANIMA_FAST_URL    Optional direct URL override for prebuilt bin-fast zip
#
# Files found in assets/ next to this script are used instead of being downloaded (same SHA256 check).
set -euo pipefail

VERSION=1.2-gemini3  # fork of sepiablue-ai/anima-cpu v1.2 with Debian 12 / Gemini VM, parallel setup & AVX-512 fast engine

SNAPREF=0
FAST=0
for arg in "$@"; do
  case "$arg" in
    --snapref) SNAPREF=1 ;;
    --fast) FAST=1 ;;
    *) printf 'anima-cpu install: unknown option %s (use --fast, --snapref, or nothing)\n' "$arg" >&2; exit 1 ;;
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
ANIMA_JOBS="${ANIMA_JOBS:-6}"
case "$ANIMA_JOBS" in ''|*[!0-9]*) ANIMA_JOBS=6 ;; esac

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

# fast_range_download URL OUT_PART SIZE JOBS
# Downloads a large file using parallel HTTP Range requests via curl, writing directly
# at each chunk's file offset (zero extra temporary disk space). Returns non-zero if the
# server does not support Range or any chunk fails so caller can fall back to single curl.
fast_range_download() {
  local url=$1 out_part=$2 size=$3 jobs=$4
  command -v python3 >/dev/null 2>&1 || return 1
  ANIMA_DL_URL="$url" ANIMA_DL_OUT="$out_part" ANIMA_DL_SIZE="$size" ANIMA_DL_JOBS="$jobs" \
    ANIMA_UA="${ANIMA_USER_AGENT:-}" python3 - << 'PYEOF'
import concurrent.futures, math, os, subprocess, sys

url = os.environ["ANIMA_DL_URL"]
out = os.environ["ANIMA_DL_OUT"]
size = int(os.environ["ANIMA_DL_SIZE"])
jobs = max(2, int(os.environ["ANIMA_DL_JOBS"]))
ua = os.environ.get("ANIMA_UA", "")

base_cmd = ["curl", "-fsS", "--retry", "3"]
if ua:
    base_cmd += ["-A", ua]

# Resolve final redirect URL once so every worker hits the CDN directly
try:
    final_url = subprocess.check_output(
        base_cmd + ["-L", "-I", "-o", os.devnull, "-w", "%{url_effective}", url],
        stderr=subprocess.DEVNULL,
    ).decode("utf-8").strip()
    if not final_url:
        final_url = url
except Exception:
    sys.exit(1)

# Pre-allocate target file to exact size
fd = os.open(out, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
try:
    os.ftruncate(fd, size)
finally:
    os.close(fd)

# Split into ~16-32 MB chunks (at least jobs chunks) for good load balance
chunk = max(8 * 1024 * 1024, min(32 * 1024 * 1024, math.ceil(size / (jobs * 2))))
ranges = []
off = 0
while off < size:
    end = min(size - 1, off + chunk - 1)
    ranges.append((off, end))
    off = end + 1

def fetch_chunk(r):
    start, end = r
    expected = end - start + 1
    cmd = base_cmd + ["-L", "-r", f"{start}-{end}", final_url]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    fd_w = os.open(out, os.O_WRONLY)
    written = 0
    try:
        pos = start
        while True:
            buf = proc.stdout.read(262144)
            if not buf:
                break
            view = memoryview(buf)
            while view:
                n = os.pwrite(fd_w, view, pos)
                pos += n
                written += n
                view = view[n:]
    finally:
        os.close(fd_w)
        proc.stdout.close()
        err = proc.stderr.read()
        proc.stderr.close()
        rc = proc.wait()
    if rc != 0 or written != expected:
        raise RuntimeError(f"range {start}-{end} failed (rc={rc}, got={written}/{expected}): {err[:120]!r}")

try:
    with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as ex:
        futs = [ex.submit(fetch_chunk, r) for r in ranges]
        for f in concurrent.futures.as_completed(futs):
            f.result()
except Exception:
    try:
        os.remove(out)
    except OSError:
        pass
    sys.exit(1)
PYEOF
}

# fetch URL OUT SHA256 [BYTES] [QUIET]
# Uses OUT as is when it exists with the right size. Otherwise downloads into OUT.part
# (resuming a partial one), checks it, and only then moves it into place.
fetch() {
  local url=$1 out=$2 sha=$3 size=${4:-} quiet=${5:-0}
  local t0
  t0=$(date +%s)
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
    local used_range=0
    if [ -n "$size" ] && [ ! -f "$out.part" ] && [ "$size" -ge 33554432 ] && [ "${ANIMA_JOBS:-1}" -gt 1 ]; then
      if fast_range_download "$url" "$out.part" "$size" "$ANIMA_JOBS"; then
        used_range=1
      fi
    fi
    if [ "$used_range" = 0 ]; then
      local curl_opts=(-fL --retry 3 -C -)
      [ "$quiet" = 1 ] && curl_opts+=(-sS)
      curl "${curl_opts[@]}" "${CURL_UA_ARGS[@]}" -o "$out.part" "$url" \
        || fail "cannot download $url (run this again to resume)"
    fi
  fi
  if [ "$(sha_of "$out.part")" != "$sha" ]; then
    rm -f "$out.part"
    fail "SHA256 mismatch for $out (the damaged file was not installed). If it happens again, the file at the source may have changed"
  fi
  mv "$out.part" "$out"
  say "ready: $out ($(( $(date +%s) - t0 ))s)"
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
import concurrent.futures, os, re, subprocess, sys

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
glibc_html = None
for m in mirrors:
    try:
        glibc_html = fetch_text(m + "pool/main/g/glibc/")
        working = m
        break
    except Exception:
        continue

if not working:
    sys.stderr.write("anima-cpu install: could not reach any Ubuntu mirror for compatibility runtime\n")
    sys.exit(1)

gcc_html = fetch_text(working + "pool/main/g/gcc-14/")
index_html = {
    "pool/main/g/glibc/": glibc_html,
    "pool/main/g/gcc-14/": gcc_html,
}

targets = [
    ("pool/main/g/glibc/", r'href="(libc6_2\.39-[^"]+_amd64\.deb)"'),
    ("pool/main/g/gcc-14/", r'href="(libstdc[^"]+_amd64\.deb)"'),
    ("pool/main/g/gcc-14/", r'href="(libgcc-s1_[^"]+_amd64\.deb)"'),
    ("pool/main/g/gcc-14/", r'href="(libgomp1_[^"]+_amd64\.deb)"'),
]

downloads = []
for rel, pat in targets:
    matches = sorted(set(re.findall(pat, index_html[rel])))
    if not matches:
        sys.stderr.write(f"anima-cpu install: package matching {pat} not found at {working + rel}\n")
        sys.exit(1)
    fname = matches[-1]
    url = working + rel + fname
    dst = os.path.join(tmpdebs, fname.replace("%2b", "+").replace("%2B", "+"))
    downloads.append((url, dst))

def dl_one(item):
    url, dst = item
    subprocess.check_call(curl_cmd(["-o", dst, url]))
    sys.stderr.write(f"downloaded compat runtime: {os.path.basename(dst)}\n")

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
    futs = [ex.submit(dl_one, item) for item in downloads]
    for f in concurrent.futures.as_completed(futs):
        f.result()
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

install_sd_cli() {
  if [ "$(cat bin-lowmem/.sd-tag 2>/dev/null || true)" != "$SD_TAG" ] || [ ! -x bin-lowmem/sd-cli ]; then
    fetch "$SD_URL" sd-lowmem.zip "$SD_SHA" "" 1
    rm -rf bin-lowmem.new
    if command -v unzip >/dev/null 2>&1; then
      unzip -q -o sd-lowmem.zip -d bin-lowmem.new
    else
      python3 -m zipfile -e sd-lowmem.zip bin-lowmem.new
    fi
    chmod +x bin-lowmem.new/sd-cli bin-lowmem.new/sd-server bin-lowmem.new/*.so* 2>/dev/null || true
    local started missing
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
}

install_fast_cli() {
  [ "$FAST" = 1 ] || return 0
  local cpu target zip_name fast_tag fast_url sha_url expected_sha started
  cpu=" $(grep -m1 '^flags' /proc/cpuinfo 2>/dev/null | cut -d: -f2) "
  for f in avx512f avx512cd avx512bw avx512dq avx512vl avx512_vnni; do
    case "$cpu" in
      *" $f "*) ;;
      *) say "note: CPU lacks $f; skipping bin-fast (using bin-lowmem)"; return 0 ;;
    esac
  done

  if case "$cpu" in *" avx512_bf16 "*) true ;; *) false ;; esac && case "$cpu" in *" avx512vbmi "*) true ;; *) false ;; esac; then
    target="avx512-vnni-bf16"
  else
    target="avx512-vnni"
  fi

  fast_tag="${ANIMA_FAST_TAG:-anima-fast-1}"
  if [ "$(cat bin-fast/.fast-tag 2>/dev/null || true)" = "${fast_tag}:${target}" ] && [ -x bin-fast/sd-cli ]; then
    return 0
  fi

  zip_name="sd-anima-fast-${target}-Linux-Ubuntu-24.04-x86_64.zip"
  fast_url="${ANIMA_FAST_URL:-https://github.com/f4ah6o/anima-cpu/releases/download/${fast_tag}/${zip_name}}"
  sha_url="${fast_url}.sha256"

  say "downloading: $zip_name"
  if ! curl -fsSL --retry 2 "${CURL_UA_ARGS[@]}" -o sd-fast.zip.part "$fast_url"; then
    rm -f sd-fast.zip.part
    say "note: prebuilt bin-fast not available at $fast_url (run 'bash tools/build_fast.sh' or trigger the Build Fast Engine workflow); using bin-lowmem"
    return 0
  fi

  expected_sha=$(curl -fsSL --retry 2 "${CURL_UA_ARGS[@]}" "$sha_url" 2>/dev/null | awk '{print $1}' || true)
  if [ -n "$expected_sha" ] && [ "$(sha_of sd-fast.zip.part)" != "$expected_sha" ]; then
    rm -f sd-fast.zip.part
    fail "SHA256 mismatch for $zip_name"
  fi
  mv sd-fast.zip.part sd-fast.zip

  rm -rf bin-fast.new
  if command -v unzip >/dev/null 2>&1; then
    unzip -q -o sd-fast.zip -d bin-fast.new
  else
    python3 -m zipfile -e sd-fast.zip bin-fast.new
  fi
  chmod +x bin-fast.new/sd-cli bin-fast.new/sd-server bin-fast.new/*.so* 2>/dev/null || true

  if started=$(bin-fast.new/sd-cli --version 2>&1); then
    :
  else
    case "$started" in
      *GLIBC_*|*GLIBCXX_*)
        setup_u24_runtime "$DEST/bin-fast.new"
        started=$(bin-fast.new/sd-cli --version 2>&1) || { rm -rf bin-fast.new sd-fast.zip; say "note: bin-fast failed to start even with compatibility runtime; keeping bin-lowmem"; return 0; }
        ;;
      *)
        rm -rf bin-fast.new sd-fast.zip
        say "note: bin-fast failed to start ($started); keeping bin-lowmem"
        return 0
        ;;
    esac
  fi

  printf '%s\n' "${fast_tag}:${target}" > bin-fast.new/.fast-tag
  rm -rf bin-fast && mv bin-fast.new bin-fast && rm -f sd-fast.zip
  say "sd-cli (bin-fast/$target): $started"
}

write_auto_launcher() {
  cat > "$DEST/sd-cli" << 'EOF'
#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -x "$DIR/bin-fast/sd-cli" ] && [ -f "$DIR/bin-fast/.cpu" ]; then
  flags=" $(grep -m1 '^flags' /proc/cpuinfo 2>/dev/null | cut -d: -f2) "
  ok=1
  for f in $(cat "$DIR/bin-fast/.cpu"); do
    case "$flags" in *" $f "*) ;; *) ok=0; break ;; esac
  done
  if [ "$ok" = 1 ]; then
    exec "$DIR/bin-fast/sd-cli" "$@"
  fi
fi
exec "$DIR/bin-lowmem/sd-cli" "$@"
EOF
  chmod +x "$DEST/sd-cli"
}

mkdir -p "$DEST/loras" "$DEST/outputs"
cd "$DEST"

# --- run sd-cli (+ compat runtime & optional bin-fast) and all model downloads in parallel ---
PIDS=()
(install_sd_cli && install_fast_cli) &
PIDS+=($!)

while IFS='|' read -r name size sha url; do
  [ -n "$name" ] || continue
  fetch "$url" "$name" "$sha" "$size" 1 &
  PIDS+=($!)
done << EOF
$MODELS
EOF

if [ "$SNAPREF" = 1 ]; then
  IFS='|' read -r name size sha url << EOF
$SNAPREF_MODEL
EOF
  fetch "$url" "$name" "$sha" "$size" 1 &
  PIDS+=($!)
fi

FAILED=0
for pid in "${PIDS[@]}"; do
  if ! wait "$pid"; then
    FAILED=1
  fi
done
[ "$FAILED" = 0 ] || fail "one or more downloads or setup steps failed (re-run install.sh to resume)"

write_auto_launcher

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
