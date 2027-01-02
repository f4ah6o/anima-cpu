"""CPU, memory, temperature and power, from a few small files in /proc and /sys: about 0.1 ms per look.

It only looks while somebody has the page open in front of them. Sensors that are slow to answer (NVMe drives, Wi-Fi)
are left alone.
"""
from __future__ import annotations

import glob
import os
import re
import time


def _read(path: str) -> str:
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return ""


def _number(path: str | None) -> int | None:
    try:
        return int(_read(path)) if path else None
    except ValueError:
        return None


class Monitor:
    def __init__(self, folder: str):
        self.folder = folder
        self.last: dict[str, tuple[int, int]] = {}
        self.cost = 0.0
        self.temp = self.power = None
        for h in sorted(glob.glob("/sys/class/hwmon/hwmon*")):
            name = _read(h + "/name").strip()
            if name in ("k10temp", "coretemp", "zenpower", "cpu_thermal"):
                self.temp = h + "/temp1_input"
            elif name == "acpitz" and not self.temp:
                self.temp = h + "/temp1_input"
            elif name == "amdgpu" and _read(h + "/power1_label").strip() == "PPT" and not os.path.exists(h + "/fan1_input"):
                # no fan of its own: graphics inside the CPU, and this is the power of the whole package
                self.power = next((p for p in (h + "/power1_input", h + "/power1_average") if os.path.exists(p)), None)
        self.gpu = next(iter(sorted(glob.glob("/sys/class/drm/card*/device/gpu_busy_percent"))), None)
        info = _read("/proc/cpuinfo")
        m = re.search(r"^model name\s*:\s*(.+)$", info, re.M)
        self.cpu = re.sub(r"\((R|TM)\)|\s+(CPU|Processor)\b|\s+w/.*$|\s+@.*$", "", m.group(1)).strip() if m else "CPU"
        self.cores = len({(p, c) for p, c in zip(re.findall(r"^physical id\s*:\s*(\d+)", info, re.M),
                                                 re.findall(r"^core id\s*:\s*(\d+)", info, re.M))}) or os.cpu_count()
        self.sample(None)

    def about(self) -> dict:
        return {"cpu": self.cpu, "cores": self.cores, "threads": os.cpu_count()}

    def sample(self, pid: int | None) -> dict:
        t0 = time.perf_counter()
        cores, total = [], 0
        for line in _read("/proc/stat").splitlines():
            if not line.startswith("cpu"):
                break
            name, *ticks = line.split()
            ticks = [int(t) for t in ticks[:8]]
            all_, idle = sum(ticks), ticks[3] + ticks[4]
            a0, i0 = self.last.get(name, (0, 0))
            self.last[name] = (all_, idle)
            used = round(100 * (1 - (idle - i0) / (all_ - a0))) if all_ > a0 else 0
            if name == "cpu":
                total = used
            else:
                cores.append(used)
        mem = {k: int(v) for k, v in re.findall(r"^(MemTotal|MemAvailable|MemFree|SwapTotal|SwapFree):\s+(\d+)",
                                               _read("/proc/meminfo"), re.M)}
        out = {"cpu": total, "cores": cores, "mem": [mem.get("MemTotal", 0) - mem.get("MemAvailable", 0), mem.get("MemTotal", 0)],
               "swap": mem.get("SwapTotal", 0) - mem.get("SwapFree", 0), "load": _read("/proc/loadavg").split(" ", 1)[0]}
        temp = _number(self.temp)
        if temp:
            out["temp"] = round(temp / 1000)
        power = _number(self.power)
        if power:
            out["power"] = round(power / 1e6)
        gpu = _number(self.gpu)
        if gpu is not None:
            out["gpu"] = gpu
        if pid:  # its own memory; the model itself is a mapped file, which the system may drop at any time
            m = dict(re.findall(r"^(RssAnon|RssFile):\s+(\d+)", _read(f"/proc/{pid}/status"), re.M))
            out["engine"] = [int(m.get("RssAnon", 0)), int(m.get("RssFile", 0))]
        try:
            disk = os.statvfs(self.folder)
            out["disk"] = [disk.f_bavail * disk.f_frsize >> 10, disk.f_blocks * disk.f_frsize >> 10]
        except OSError:
            pass
        self.cost = (time.perf_counter() - t0) * 1000
        out["cost"] = round(self.cost, 3)
        return out
