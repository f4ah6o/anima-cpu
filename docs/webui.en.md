# WebUI

[日本語](webui.md) | English | [简体中文](webui.zh.md)

A page for drawing, looking and searching in the browser. It runs on Python's standard library alone, so there is nothing to install after `install.sh` (no `pip`, no `npm`). It is meant for desktop computers; on Muse's VM, only starting it was checked.

<img src="https://raw.githubusercontent.com/sepiablue-ai/anima-cpu/main/docs/images/webui.jpg" width="860" alt="The WebUI">

## Start

```sh
bash ~/anima-cpu/install.sh --snapref   # if not done yet (--snapref only for reference pictures)
bash ~/anima-cpu/webui.sh
```

The browser opens `http://127.0.0.1:7860/`. You need Python 3.9 or later and a recent browser (Chrome, Edge, Safari or Firefox).

- In WSL2, open `http://localhost:7860/` in the browser of Windows.
- After updating with `git pull` and `install.sh`, start the WebUI again.

| Option | Meaning |
|---|---|
| `--port N` | another port (the next free one is used when it is taken) |
| `--lan` | reachable from phones and other devices in the same network ([below](#from-other-devices)) |
| `--no-open` | do not open the browser |
| `--home DIR` | where `install.sh` put everything (`~/anima`, or `ANIMA_HOME`) |
| `--allow-host NAME` | also answer to another host name, such as that of a reverse proxy |

## From other devices

```sh
bash ~/anima-cpu/webui.sh --lan
```

1. Open the address printed after "other devices" at the start (`http://…:7860/?token=…`) on a computer or phone in the same network.
2. The device remembers the key: from then on, `http://…:7860/` is enough. The key stays the same when the WebUI is started again.

- What follows `?token=` is the key. Whoever knows it can draw, and see and delete the pictures. To change it, stop the WebUI and delete `~/anima/webui/token`; the next start with `--lan` makes a new one.
- The connection is not encrypted. Use it in networks you trust, and do not open it to the internet. From elsewhere, a VPN is the safe way: with Tailscale, for example, put the VPN address or name of the computer that runs the WebUI in place of the address in the URL.
- If the page does not open, see whether a firewall closes port 7860.
- Copying a picture to the clipboard is something browsers do not allow on unencrypted pages, so it does not work on other devices. Saving does.

## Draw

- Write the **prompt** as tags. **Tags** offers a list of 660 to choose from; typing Japanese suggests the English tag.
- **Finish** shows how long a picture will take on this computer. That is learned only from the pictures drawn on it, and the time left is put right with every step. For the first picture, and the first one after an update of `sd-cli` or a change of the number of threads, the numbers appear when the first step is done.
- For large images, choose between **Normal** and **Quick** (since v1.5). Quick works from about 980,000 pixels and redraws small faces by itself. If it cannot be chosen, run `install.sh` and start the WebUI again.
- The picture appears while it is drawn. More can wait in the queue; ∞ keeps drawing until you stop it.
- **All settings** has everything: sampler, CFG, two-stage drawing, sigmas and so on. What differs from the standard is marked; click the mark to put it back.
- `(smile:1.2)` for emphasis (or Ctrl+Up/Down), `{morning|night}` for a random choice, and `__name__` for a random line of `~/anima/wildcards/name.txt`.

| | |
|---|---|
| **LoRA** | Found in `~/anima/loras/`, in `loras/` of this repository and in folders added in the settings; or drop a file on the page. The trigger word is guessed from the tags it was trained with |
| **Reference** | Draws the character of one picture in another scene (SnapRef) |
| **Base image** | Redraws a picture, or only the part you paint |
| **Refine** | Works out the details of a finished picture at 1.5 times the size |
| **Comparison table** | Varies one or two settings and shows the results side by side; can be saved as one picture |

### LoRA formats

LoRAs in the sd-scripts format (`lora_unet_*`) and in the ComfyUI format (`diffusion_model.*`) both work as they are. Where needed they are converted automatically, kept in `~/anima/loras/converted/`, and read from there the next time.

- Converting a 132 MB LoRA took about 0.1 s and 17 MB of memory.
- Whether a LoRA is converted already is told by its weights, not its name: files converted by hand earlier are found too, and a LoRA trained again is converted again.
- A LoRA present in two formats is listed once.

The same on the command line; it prints the path of a file sd-cli can use:

```sh
python3 ~/anima-cpu/tools/convert_lora.py --auto <LoRA>.safetensors
```

## Browse and search

<img src="https://raw.githubusercontent.com/sepiablue-ai/anima-cpu/main/docs/images/webui_library.jpg" width="860" alt="The library">

Everything in `~/anima/outputs/` is there, including what `sd-cli` drew, with its settings. Add the output folders of ComfyUI or AUTOMATIC1111 under “More folders to browse” to search them the same way (their files are not moved).

| Type | To find |
|---|---|
| `night city` | pictures with both words |
| `"long hair"` | pictures with exactly this |
| `夕焼け` | Japanese works too (pictures with `sunset`) |
| `-glasses` | pictures without glasses |
| `lora:name` `seed:42` `size:832x1216` `steps:>=8` | by settings |

There are filters for time, shape and how a picture was made, favourites, albums, a comparison of two pictures, and saving many as a ZIP. Deleted pictures go to the trash and can be put back until it is emptied. The settings are kept inside the picture files; they can be left out when saving.

## How light it is

Measured on 2026-12-29 with v1.3 on an AMD Ryzen AI Max+ 395 (16 cores) with 128 GB of memory, Ubuntu 24.04. How long drawing takes depends very much on the CPU.

| | Measured |
|---|---|
| 512×512, 4 steps | `sd-cli` 2.67 s, WebUI **2.44 s** |
| 832×1216 in two stages (4 + 1 steps) | `sd-cli` 5.80 s, WebUI **5.72 s** |
| What having the page open costs (832×1216) | nothing (5.67 s with it, 5.72 s without) |
| CPU when idle (of one core) | page in view: server 0.1 to 0.3%, browser 0.4 to 0.5%; no page: 0.0% |
| Memory of the server | about 31 MB (about 60 MB with 10,000 pictures) |
| Searching 10,000 pictures | 1 to 3 ms, 3 to 10 ms including the update of the page |
| Scrolling through 10,000 pictures | 60 fps (16.8 ms for the slowest frame) |
| Reading 10,000 pictures the first time | about 2 s (after that the wall appears in about 0.2 s) |

Drawing times are medians of 4 runs each, alternating, each after a rest of 8 s (one picture right after the other is a little slower: this computer then reaches its power limit). Those of the WebUI include previews and saving. The 10,000 pictures are a test library of small PNGs.

- The bundled `sd-server` draws instead of sd-cli: it keeps the model loaded, so that from the second picture on there is no loading to wait for. When idle it is stopped and the memory is free again (after 10 minutes where there is plenty of memory, at once where there is little).
- CPU, memory and temperature are read from a few small files, and only while the page is in view. Slow sensors (SSDs, Wi-Fi) are left alone.
- Searching and filtering happen in the browser; the server is not asked.
- A gentler “Use of the CPU” in the settings keeps other programs responsive while drawing.

## Keys

| | |
|---|---|
| `Ctrl+Enter` | draw, or add to the queue |
| `Ctrl+K` | find anything: actions, tags, LoRAs, pictures |
| `1` `2` `/` | draw, browse, search |
| `F` `R` `G` `C` `S` `Del` | favourite, load the settings, another one, compare, save, trash |
| `?` | the whole list |

## Files and safety

- Pictures go to `~/anima/outputs/<date>/`, everything else (index, thumbnails, settings, trash) to `~/anima/webui/`. If `library.db` is deleted, pictures and settings are read back from the files; favourites and albums are lost.
- Nothing is sent anywhere.
- Normally only this computer can open the page, and other web sites cannot act on it. With `--lan`, only devices that know the key can. The connection is not encrypted: use it in networks you trust.

## How it is made

`webui/server.py` is the entry point, `app/` the server (Python's standard library only), `static/` the page (JavaScript without a build step). Thumbnails are made by the bundled `sd-cli` as well.

```sh
python3 webui/tests/test_webui.py   # tests that need no model
```
