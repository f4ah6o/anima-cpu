# anima-cpu

[日本語](README.md) | English

**Version: v1.3** ([changes](#changes); not related to the number of the model, Anima Turbo v1.1)

Steps and scripts for generating Anima illustrations on a CPU-only machine without a GPU (such as a Muse VM with about 1.1 GB of free memory).

This is an unofficial project, not affiliated with Anima's developer (CircleStone Labs), stable-diffusion.cpp or SnapRef.

## What it does

- Generates Anima illustrations on the CPU alone with stable-diffusion.cpp (sd-cli) and a minimal set of models
- Measured on a Muse VM (the current Q4 model, AMD EPYC 9D25 / `zen4`). Muse's CPUs are shared, so times vary by nearly 2× with the load and free memory:

  | Setting | v1.2 (CPU idle) | v1.1 reference |
  |---|---|---|
  | 512×512, 4 steps | 1 min 16 s (low free RAM: 1 min 32 s) | 1 min 31 s |
  | 832×1216, two stages (t2i) | 2 min 09 s to 2 min 19 s | 2 min 58 s to 3 min 15 s (busy: 5 min 10 s) |
  | 832×1216, two stages (character LoRA) | 3 min 05 s | 3 min 20 s |
  | 832×1216, two stages (SnapRef, cache hit) | 3 min 11 s (first: 3 min 45 s) | 3 min 47 s |
  | 512×512, character LoRA | not measured | 2 min 38 s (busy) |
  | 512×512, SnapRef, first / next image | not measured | 3 min 15 s to 3 min 28 s / 2 min 38 s (busy) |

  The v1.2 figures were measured with `anima-lowmem-6` (2026-12-27, EPYC 9D25). See the comparison below and [docs/benchmarks.md](docs/benchmarks.md) for the same-host comparison and details.
  v1.3 draws the same images in even less time. It was measured under different conditions, so it is not in this table but in [v1.2 vs v1.3](#v12-vs-v13-two-stage-8321216-measured-on-muse-2026-12-29).
  - Large images such as 832×1216 take about 40% of the time in two stages: drawn at half size, then enlarged and finished (measured on Muse: about 7 min in one stage → 2 min 58 s to 3 min 15 s in v1.1 → 2 min 09 s to 2 min 19 s in v1.2). In v1.2 `--vae-tiling` is no longer needed. The composition differs from one stage for the same seed
  - A character LoRA used to make it about 1.3 times longer (Q3); on WSL2 (512×512) it adds almost nothing, and on Muse (two-stage 832×1216) it went from 200.4 s in v1.1 to 184.7 s in v1.2 (-8%)
- Converts character LoRAs in sd-scripts or ComfyUI format to the sd.cpp format so they can be applied (`tools/convert_lora.py`; see SKILL.md)
- **Draws the character of one reference picture, without a LoRA** ([SnapRef](https://github.com/ArcAnima/SnapRef) v3, ported to sd.cpp: `-r picture --snapref snapref_v3.safetensors`). From the second image of the same picture on, what was read from it is reused, which takes less time (measured on Muse: 3 min 45 s → 3 min 11 s at two-stage 832×1216 in v1.2; 3 min 15 s → 2 min 38 s at 512×512 busy in v1.1)
- **A fast engine: the same images, to the last pixel, in less time** (for CPUs with AVX-512 VNNI; at 832×1216, 23 to 27% less on Muse and about 50% less on a Ryzen AI Max+ 395; part of the released sd-cli since v1.3, nothing to set up, see [below](#the-fast-engine-avx-512))

## v1.2 vs v1.3 (two-stage 832×1216, measured on Muse, 2026-12-29)

<img src="https://raw.githubusercontent.com/sepiablue-ai/anima-cpu/main/docs/images/muse_v12_vs_v13_832x1216.jpg" width="560" alt="v1.2 vs v1.3 comparison (upper part of the 832x1216 images)">

The picture shows only the upper part of the 832×1216 portrait images, cropped, scaled down and placed side by side.

Measured on the same Muse VM (AMD EPYC 9D25, `libggml-cpu-zen4.so`, published Q4_K_M, 4 + 1 steps, `--cfg-scale 1`, euler/beta, `-t 2`, seed 42) with the released sd-cli of each version:

| Condition (two-stage 832×1216) | v1.2 (`anima-lowmem-6`) | v1.3 (`anima-lowmem-7`) | Change |
|---|---:|---:|---:|
| t2i (mean of 2 runs) | 134.4 s | **103.7 s** | **-23%** |
| Character LoRA | 147.4 s | **108.3 s** | **-27%** |
| SnapRef (new reference picture) | 176.1 s | **130.5 s** | **-26%** |

- In all three cases the images of v1.2 and v1.3 are the same to the last pixel (compared on the original PNGs written by sd-cli).
- The character LoRA and SnapRef figures are from one run each. Muse's CPU is shared, so times change from run to run.

## v1.1 vs v1.2 (two-stage 832×1216, measured on Muse, 2026-12-27)

<img src="docs/images/muse_v11_vs_v12_832x1216.jpg" width="560" alt="v1.1 vs v1.2 832x1216 comparison">

Measured on the same Muse VM host (AMD EPYC 9D25, `libggml-cpu-zen4.so`, published Q4_K_M, 4 + 1 steps, `--cfg-scale 1`, euler/beta, `-t 2`), using each version's standard settings (v1.1 with `--vae-tiling`, v1.2 without `--vae-tiling`):

| Condition (two-stage 832×1216) | v1.1 (`anima-lowmem-5`) | v1.2 (`anima-lowmem-6`) | Speedup |
|---|---:|---:|---:|
| t2i (seed 42) | 177.5 s | **139.1 s** | **-22%** |
| Character LoRA (seed 45) | 200.4 s | **184.7 s** | **-8%** |
| SnapRef (seed 42, cache hit) | 227.4 s | **190.5 s** | **-16%** |

- VAE decoding dropped from about 24 s to about 14 s in all three cases while cutting peak anonymous memory from 2316 MiB to 477 MiB without `--vae-tiling`.
- Composition matches across all three cases with no breakdown (small details shift slightly due to `trim_text.patch` and AVX-512 BF16 flash-attention rounding).
- A SnapRef cache saved under v1.1 with `--vae-tiling` is recreated once when `--vae-tiling` is removed in v1.2 (later runs reuse the new cache and produce byte-identical images).

## From Q3 to Q4 (measured on WSL2, 2026-12-22)

**The Q4 figures in this section are from our own Q4 build (1316 MB).** install.sh fetches the published Q4_K_M (1384 MB), which is quantized differently; the items in this table have not been measured for it (for its time on Muse, see the table above).

| | Before (Q3) | Now (Q4 + low-memory sd-cli) |
|---|---|---|
| Closeness to the unquantized model (PSNR, mean of 6 prompts) | 12.3 dB | 16.7 dB |
| Peak memory | 1876 MiB | about 1140 MiB (while sampling; about 250 MiB while decoding) |
| Sampling (memory limit 1000 MB / 800 MB) | 83.7 s / 84.7 s | 86.6 s / 84.4 s |

- The model is about 290 MB larger (the published one about 360 MB), but weights needed only once are released first and only what does not fit in free memory is streamed from the disk, so sampling memory and time stay about the same.
- Decoding skips the frames it would throw away and takes about 30% less time (7.8 s → 5.4 s on WSL2). The images do not change.
- Arms and hands can still break. The unquantized model does it too.
- The pixels are exactly as sd-cli wrote them; only the generation info embedded in the PNG was removed.

## Examples (earlier Q3, measured on Muse, 2026-12-13)

<img src="docs/images/muse_512x512_4step.png" width="384" alt="An example">

- 512×512, 4 steps, `--cfg-scale 1`, euler, `-t 2`: 149.9 s (sampling 122.6 s, decode 24.4 s), while Muse's CPU was busy.
- With a character LoRA under the same conditions: 198.1 s (sampling 168.0 s, decode 24.6 s), about 1.3 times longer.
- The pixels are exactly as sd-cli wrote them (no resizing or retouching); only the generation info sd-cli embeds in the PNG (the prompt and so on) was removed.

## A character from a reference picture (SnapRef, earlier Q3, measured on WSL2, 2026-12-17)

<img src="docs/images/snapref_reference.png" width="256" alt="Reference picture"> <img src="docs/images/wsl_snapref_512x512_4step.png" width="256" alt="With SnapRef"> <img src="docs/images/wsl_nosnapref_512x512_4step.png" width="256" alt="Without SnapRef">

From left: the reference picture, with SnapRef, without SnapRef (same prompt and seed). The prompt names no hair, eyes or clothes, only the scene (`1girl, solo, upper body, sitting at a cafe table, holding a coffee cup, ...`).

- 512×512, 4 steps, `--cfg-scale 1`, euler, `-t 2` (Intel Core i3-12100F, WSL2): 78.7 s without SnapRef, 115.6 s with it (23.9 s of which is the reference pass).
- sd-cli shrinks the reference picture to about 512×512 (0.25 megapixels, aspect kept, never enlarged).
- The port gives the same results as the official SnapRef node for ComfyUI: with the same model and seed, ComfyUI and sd.cpp differ as little as they do without SnapRef (PSNR 35.1 dB). Details in [docs/benchmarks.md](docs/benchmarks.md).
- The pixels are exactly as sd-cli wrote them; only the generation info embedded in the PNG was removed.

## Installation

For Linux x86_64. Requires `curl`, `sha256sum`, and either `unzip` or `python3` to extract the zip.

```sh
git clone --depth 1 https://github.com/sepiablue-ai/anima-cpu ~/anima-cpu
bash ~/anima-cpu/install.sh
```

- Puts sd-cli (in `bin-lowmem/`) and the models in `~/anima/` (change with the `ANIMA_HOME` environment variable). About 2 GB in total. An earlier `bin/`, `bin-snapref/` and `anima-q3.gguf` are left alone.
- Files in the repository's `assets/` are used instead of being downloaded (with the same SHA256 check).
- Checks the SHA256 of every file. Safe to run any number of times: files already in place are not downloaded again, and an interrupted download resumes where it stopped.
- sd-cli needs `libgomp.so.1`. Where it is missing, install.sh stops; install it with `sudo apt install libgomp1` or similar.
- To draw a character from a reference picture (SnapRef), run `bash ~/anima-cpu/install.sh --snapref` once: it adds the SnapRef v3 adapter (764 MB). Without `--snapref` nothing is added and everything stays as before.

### Updating (from v1.2 or earlier)

Run `git pull`, then `install.sh` again:

```sh
git -C ~/anima-cpu pull
bash ~/anima-cpu/install.sh
```

- Only what has changed is downloaded. From v1.2 to v1.3 that is sd-cli (about 36 MB); the models, LoRAs and your images stay as they are.
- When an agent uses this as a skill, updates are automatic: the skill has it run both commands every time before drawing.

### What install.sh does

So that you can check it before running it:

- **Downloads:** the release of the sd.cpp fork (the sd-cli zip), three Hugging Face repositories (Q4 model, text encoder and VAE), and madebyollin/taehv on GitHub (the tiny VAE). With `--snapref`, also SnapRef v3 on Hugging Face. See the Contents table below.
- **Checks:** every file is compared with the SHA256 written in install.sh before it is put in place, and is not put in place if it does not match.
- **Writes to:** `~/anima/` only (change it with `ANIMA_HOME`). It does not use sudo.
- **Runs:** the extracted sd-cli once with `--version`, to check that it starts.

## Generating

After installing, the steps are in [skills/anima-cpu/SKILL.md](skills/anima-cpu/SKILL.md): command examples and converting LoRAs. It is also in the format of a skill for agents such as Claude.

## The fast engine (AVX-512)

By [robustonian](https://github.com/robustonian) ([PR #2](https://github.com/sepiablue-ai/anima-cpu/pull/2)). It is part of the released sd-cli since v1.3, and CPUs that support it use it by themselves.

It makes drawing and decoding faster on CPUs with AVX-512 VNNI (AMD Zen 4 / Zen 5, Intel Ice Lake, Cascade Lake and later server CPUs, among others). The images are **the same as those of v1.2, to the last pixel**. Other CPUs go on with the original code and draw the same images. How much time it saves depends on the CPU and on how busy it is.

Measured on 2026-12-29, with builds from before the release that have the same patches as v1.3. For the released v1.3 on Muse, see [v1.2 vs v1.3](#v12-vs-v13-two-stage-8321216-measured-on-muse-2026-12-29):

| | v1.2 | Fast engine | Change |
|---|---:|---:|---:|
| Muse, 832×1216, t2i | 154.5 s | **116.8 s** | -24% |
| Muse, 832×1216, character LoRA | 151.5 s | **128.7 s** | -15% |
| Muse, 832×1216, SnapRef | 218.7 s | **167.1 s** | -24% |
| Ryzen, 512×512, 4 steps | 5.09 s | **2.52 s** | -50% |
| Ryzen, 832×1216, two stages | 11.14 s | **5.52 s** | -50% |
| Ryzen, 512×512, character LoRA | 7.47 s | **3.24 s** | -57% |
| Ryzen, 832×1216, two stages, character LoRA | 13.86 s | **6.74 s** | -51% |
| Ryzen, 512×512, SnapRef (second image on) | 6.97 s | **3.10 s** | -56% |

Muse's CPU is shared, so its times change from run to run. The Ryzen is an AI Max+ 395 (16 cores, set to 54 W): `sd-cli` from start to saved file, the two in turn, 3 runs each after a rest of 8 s, medians.

On the Ryzen, the peak anonymous memory went from 219 to 172 MB at 512×512, from 518 to 495 MB at 832×1216 and from 725 to 194 MB with SnapRef from the second image on. Reading a new reference picture takes slightly more, 894 instead of 830 MB. CPUs without AVX-512 BF16 (Ice Lake, Cascade Lake and others) gain less: about 30% less time in virtual machines on this Ryzen.

- **Turning it off:** `SD_FAST_BLOCK=0`, `SD_FAST_CONV=0` and `SD_FAST_MATMUL=0` go back to the original code for each part (the image is the same).
- **Checked:** every pixel is the same in 55 combinations of size, steps, CFG, LoRAs, init images, SnapRef and other options, with GCC 11 to 15, and on four kinds of CPUs in virtual machines (Zen 4, Cooper Lake, Ice Lake, Cascade Lake). The images are the same on Muse, on a Core i3-12100F without AVX-512 (the published Q4_K_M) and on a Xeon with AMX (Sapphire Rapids). Machines other than those named here have not been tried yet. How it works and how it was measured: [docs/benchmarks.md](docs/benchmarks.md#the-fast-engine-2026-12-29).

## Notes for Muse

- **Muse's chat replies slow down while installing and while generating.** Muse's VM has shared CPUs (worth about 1.5 cores), and the agent itself runs on the same VM's CPU and memory. Installing takes a few minutes and each image about 1.5 to 3.5 minutes (longer when busy or depending on settings and host CPU); expect the chat to respond sluggishly meanwhile.
- Generate one image at a time, in the foreground (two at once run out of memory and get killed).

## Contents (models are not bundled)

The model files are not part of this repository. install.sh fetches them from the sources below (Anima and Qwen3 are GGUF quantizations by third parties).

| Saved as | What | Source |
|---|---|---|
| `anima-q4.gguf` | Anima Turbo v1.1 Q4_K_M (about 1.4 GB) | vanes430/Anima-Turbo-V1.1-GGUF |
| `qwen3-q4.gguf` | Qwen3-0.6B-Base Q4_K_S (about 366 MB, text encoder) | mradermacher/Qwen3-0.6B-Base-GGUF |
| `vae.safetensors` | qwen_image_vae (243 MB) | Comfy-Org/Qwen-Image |
| `taew.safetensors` | TAEHV taew2_1 (22 MB, tiny VAE; full VAE 179 s → 27 s initially, ~4 s at 512×512 and ~14 s at 832×1216 in v1.2) | madebyollin/taehv (GitHub) |
| `snapref_v3.safetensors` | SnapRef v3 adapter (764 MB, only with `--snapref`) | 0ppxnhximxr/snapref-v3 |
| `bin-lowmem/` | stable-diffusion.cpp `master-1239-786ac39` with SnapRef, the low-memory change and the fast engine, Linux x86_64 CPU build (below) | sepiablue-ai/stable-diffusion.cpp (fork) |

### The sd-cli in bin-lowmem/

[sepiablue-ai/stable-diffusion.cpp](https://github.com/sepiablue-ai/stable-diffusion.cpp/tree/anima-snapref) (branch `anima-snapref`, c449be7), which has SnapRef ported to it, with [patches/anima_lowmem.patch](patches/anima_lowmem.patch) (low memory), [patches/tae_skip_frames.patch](patches/tae_skip_frames.patch) (less work in decoding), [patches/modulate_simd.patch](patches/modulate_simd.patch) and [patches/ggml_attention.patch](patches/ggml_attention.patch) (less work in sampling; apply the latter inside `ggml`), [patches/snapref_cache.patch](patches/snapref_cache.patch) (saves and reuses what SnapRef reads from the picture), [patches/tae_bands.patch](patches/tae_bands.patch) (decodes in bands of rows, with less memory), [patches/trim_text.patch](patches/trim_text.patch) (leaves out the padding of the text) and [patches/ggml_cpu_opt.patch](patches/ggml_cpu_opt.patch) (row-parallel sequential `im2col`, AVX-512/AVX2 `quantize_row_q8_K`, AVX-512 BF16 flash attention, and hoisted SoftMax reduction; apply inside `ggml` after `ggml_attention.patch`) applied in this order and built with the CMake options of the upstream Linux release plus `GGML_LLAMAFILE=ON` (faster LoRAs and decoding; the rounding order changes, so images differ very slightly from earlier builds). `trim_text.patch` and AVX-512 BF16 flash attention change the rounding very slightly, and with 4 steps the details of an image differ from v1.1 for the same seed (no loss of quality was seen). `SD_ANIMA_LOWMEM=0` turns the low-memory change off, and `SD_ANIMA_RAM_MB=N` sets the memory for the weights (default: available memory − 300 MB). `SD_ANIMA_TRIM_TEXT=0` keeps the text padding, `SD_TAE_BAND_MB=0` turns off banded decoding, and `SD_FA_BF16=0` turns off AVX-512 BF16 flash attention. With SnapRef the peak memory is 2034 MiB for the first image of a picture and 1389 MiB for later ones (512×512, WSL2).

v1.3 adds the two patches of the fast engine, [patches/fast_engine.patch](https://github.com/sepiablue-ai/anima-cpu/blob/v1.3/patches/fast_engine.patch) and [patches/fast_ggml.patch](https://github.com/sepiablue-ai/anima-cpu/blob/v1.3/patches/fast_ggml.patch) (applied inside `ggml`, after the other two). Matrix products, self-attention, cross-attention, feed-forward (LoRAs and SnapRef included) and convolutions are each computed as one operation, without writing the values in between to memory. The order of additions and roundings is that of the original code, so the result does not change. The source with the patches for sd.cpp applied is the branch [anima-lowmem](https://github.com/sepiablue-ai/stable-diffusion.cpp/tree/anima-lowmem) of the fork.

## License

The files in this repository (scripts and documentation) are under the [MIT License](LICENSE). It covers only the files in this repository: the models and stable-diffusion.cpp that install.sh downloads are under the licenses of their own sources.

The sd-cli in `bin-lowmem/` is a fork of stable-diffusion.cpp (MIT License) that includes code ported from SnapRef (Apache-2.0); the license notices are in the fork and in its zip. The SnapRef v3 adapter is under the same CircleStone Labs Non-Commercial License as Anima.

`anima-q4.gguf` is a version of Anima Turbo v1.1 modified (quantized) by a third party and not an official product.

Anima is under the CircleStone Labs Non-Commercial License. The model and its derivatives (including LoRAs) are for non-commercial use only. A LoRA converted with `tools/convert_lora.py` is a derivative of the original LoRA, so it is also for non-commercial use only. The generated images (Outputs) themselves are stated to be usable commercially. See the official model card and LICENSE for details.

## Status

- **Muse's VM (2026-12-27, v1.2, the published Q4_K_M):** fresh install (`install.sh --snapref`), 512×512 (1 min 16 s, peak anonymous memory 205 MiB), and two-stage 832×1216 (t2i 2 min 09 s to 2 min 19 s, peak anonymous memory 477 MiB; character LoRA 3 min 05 s; SnapRef cache hit 3 min 11 s) were checked on AMD EPYC 9D25 (`zen4`). Two-stage 832×1216, character LoRA, and SnapRef were also verified to complete on an Intel Xeon Platinum 8321HC (`cooperlake`) host.
- **Muse's VM (2026-12-29, v1.3, AMD EPYC 9D25 / `zen4`):** two-stage 832×1216 with t2i, a character LoRA and SnapRef (a new reference picture): the same images as v1.2 to the last pixel, in 23 to 27% less time.
- **WSL2 (Ubuntu 24.04, v1.2):** 512×512, 832×1216 in two stages, a character LoRA, SnapRef, and offline install were checked with a Q4 of Anima base.
- **WSL2 (Ubuntu 24.04, Core i3-12100F, no AVX-512, v1.3):** a new installation into an empty folder, updating from v1.2, and the same images as v1.2 to the last pixel with the published Q4_K_M (512×512, 832×1216 in two stages, a character LoRA, SnapRef) were checked.
- **AMD Ryzen AI Max+ 395 (Ubuntu 24.04, 2026-12-29):** the fast engine was checked by robustonian.

## Changes

### v1.3 (2026-12-29)

The fast engine and the changes to the LoRA converter were contributed by [robustonian](https://github.com/robustonian) ([PR #2](https://github.com/sepiablue-ai/anima-cpu/pull/2)).

- The released sd-cli now has the fast engine: on CPUs with AVX-512 VNNI the same images, to the last pixel, in less time (at 832×1216, 23 to 27% less on Muse and about 50% less on a Ryzen AI Max+ 395)
- `tools/convert_lora.py` also reads LoRAs in the ComfyUI format. With `--auto` it converts only when needed and finds a file converted earlier by itself. It needs less memory (142 → 17 MB for a 132 MB LoRA)
- To update, run `git pull` and `install.sh`: only the new sd-cli (`anima-lowmem-7`, about 36 MB) is fetched, and the models stay. A `~/anima/bin-fast/` made with `tools/build_fast.sh` is not used any more and can be deleted

### v1.2 (2026-12-27)

- Less memory for decoding (measured on Muse: anonymous memory 624 → 205 MiB at 512×512, 2316 → 477 MiB at 832×1216). The images do not change, and 832×1216 no longer needs `--vae-tiling`
- Faster decoding via row-parallel sequential `im2col` (measured on Muse: 6.54 → 3.76 s at 512×512, ~24 s tiled / 38.69 s untiled → ~14 s at 832×1216)
- Faster sampling via trimmed text padding, AVX-512/AVX2 `quantize_row_q8_K`, and AVX-512 BF16 flash attention (same-host Muse two-stage 832×1216: t2i 177.5 → 139.1 s [-22%], character LoRA 200.4 → 184.7 s [-8%], SnapRef 227.4 → 190.5 s [-16%]; 512×512 91.3 → 75.7 s). Rounding differs, so the details of an image differ from v1.1 for the same seed (`SD_FA_BF16=0` turns off BF16 flash attention)
- When removing `--vae-tiling`, an existing SnapRef cache is recreated once (later runs reuse the new cache)

### v1.1 (2026-12-23)

- Q4 model instead of Q3
- A low-memory sd-cli that adapts to the free memory
- Faster sampling, decoding and LoRAs
- Two-stage generation for large images such as 832×1216 in less time
- SnapRef saves what it reads from a reference picture and reuses it (the 5 used last are kept)

### v1.0 (2026-12-17)

- Generation with the Q3 model, converting and applying character LoRAs, SnapRef (the character of a reference picture without a LoRA)
