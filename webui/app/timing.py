"""How long pictures take on this computer: learned from the ones drawn before, and put right while one is being drawn.

No speed is written down here, because computers differ in more than one number: caches, disks, memory, power limits, and
whatever else runs on them. Known beforehand is only how much work the parts of a picture are, compared with each other
(in units). What a unit costs is measured, for every size and kind of picture on its own; a picture unlike all the others
goes by those that come closest. Before the first step of the first picture there is nothing to go by, and no number.
"""
from __future__ import annotations

import math
import os
import re
import zlib
from pathlib import Path

TWICE = {"heun", "dpm2", "dpm++2s_a", "res_2s"}  # samplers that run the model twice a step, but once in the last one
DECODE = {"tae": 0.35, "vae": 6.5}  # units for every megapixel made from what the model draws
ENCODE = {"tae": 0.2, "vae": 3.0}   # units for every megapixel read
KEPT = 80                           # as many measurements are remembered
NEWEST = 0.7                        # the weight of the latest picture: the one before says most about the next
SHARED = 0.25                       # so much of a change of one kind is expected of the others, too
UNSURE = 0.4                        # a guess that may be further off than this is not shown
FADE = 0.8                          # a step counts this much less for every one drawn after it


def computer() -> int:
    """Stands for the processor: what was learned on another computer does not count when the folder is copied."""
    try:
        info = Path("/proc/cpuinfo").read_text()
    except OSError:
        info = ""
    names = set(re.findall(r"^(?:model name|cpu model|Model|Hardware|uarch|CPU part)\s*:.*$", info, re.M))
    return zlib.crc32("\n".join([*sorted(names), str(os.cpu_count())]).encode())


def fast_align(w: int, h: int) -> tuple[int, int]:
    """Align target dimensions to nearest multiple of 32 (half-away-from-zero, min 64), matching C++ align_to_32."""
    return max(64, int(math.floor(w / 32.0 + 0.5)) * 32), max(64, int(math.floor(h / 32.0 + 0.5)) * 32)


def fast_active(p: dict, available: bool = True) -> bool:
    """Whether --fast will use Steppe 2x upscale rather than falling back to normal mode."""
    if not available or not p.get("fast") or p.get("init"):
        return False
    aw, ah = fast_align(p["width"], p["height"])
    return aw * ah >= 980_000


def first_pass(p: dict, fast_available: bool = True) -> tuple[int, int] | None:
    """The size of the first of two stages, or None when the picture is drawn in one."""
    w, h = p["width"], p["height"]
    if fast_active(p, fast_available) or p["hires"] == "off" or p["init"] or (p["hires"] == "auto" and w * h < 500_000):
        return None
    ratio = max(p["hires_ratio"], (250_000 / (w * h)) ** 0.5)  # the model draws badly below about 512x512
    if ratio > 0.95:
        return None
    return round(w * ratio / 16) * 16, round(h * ratio / 16) * 16


def left(into: float, part: float, rest: float, sure: float) -> float:
    """Seconds left, from Clock.time(). A part that takes longer than expected is not over yet, and those after it may
    well be slower, too. (The page does the same sum between two reports: fraction() in stage.js.)"""
    return max(part - into, into * 0.1) + rest * (sure + max(into, part)) / (sure + part)


class Timing:
    """What a unit of work costs. known: [part, setup, kind, megapixels, seconds for a unit, times measured], latest first."""

    def __init__(self, library, config):
        self.library, self.config, self.computer = library, config, computer()
        kept = library.kv("timing", {})
        self.known = kept.get("known", []) if kept.get("computer") == self.computer else []

    def setup(self) -> list:
        c = self.config
        return [c.release, *(c[k] for k in ("model", "threads", "lowmem", "ram_mb", "bf16", "trim_text"))]

    def _near(self, part: str, kind: list, size: float) -> list[tuple[float, list]]:
        """The measurements that say something about this one, each with how far off it may be (as a share)."""
        setup, out = self.setup(), []
        for e in self.known:
            if e[0] != part or (e[2] != kind and part != "step"):
                continue
            off = 0.1 * abs(math.log(size / e[3])) + 0.1 * sum(a != b for a, b in zip(e[2], kind))
            out.append((off + (0.5 if e[1] != setup else 0), e))
        return sorted(out, key=lambda x: x[0])

    def look(self, part: str, kind: list, size: float = 1.0) -> tuple[float, float]:
        """(seconds for a unit, how far off that may be); (0, inf) when nothing is known."""
        near = self._near(part, kind, size)
        if not near:
            return 0.0, math.inf
        off, e = near[0]
        if off < 0.005:  # this very kind and size (within 5%)
            return e[4], 0.1 if e[5] > 1 else 0.15
        weights = [math.exp((off - o) / 0.05) for o, _ in near]
        return math.exp(sum(w * math.log(e[4]) for w, (_, e) in zip(weights, near)) / sum(weights)), math.hypot(0.15, off)

    def learn(self, part: str, kind: list, size: float, seconds: float) -> None:
        near = self._near(part, kind, size)
        if near and near[0][0] < 0.005:
            e = near[0][1]
            change = seconds / e[4]
            e[4] += (seconds - e[4]) * NEWEST
            e[5] += 1
            self.known.remove(e)
            if part == "step" and kind[3] == "off":  # the computer is slower now, or faster: not only for this kind
                for other in self.known:             # (but with caching, how many steps are left out changes as well)
                    if other[1] == e[1]:
                        other[4] *= change ** SHARED
        else:
            e = [part, self.setup(), kind, size, seconds, 1]
        self.known = [e, *self.known][:KEPT]

    def save(self) -> None:
        known = [[*e[:3], round(e[3], 4), float(f"{e[4]:.5g}"), e[5]] for e in self.known]
        self.library.set_kv("timing", {"computer": self.computer, "known": known})

    # --- pictures ---
    def steps(self, p: dict) -> list[list[tuple[list, float, float]]]:
        """For each stage of the picture, (kind, megapixels, units) of its steps."""
        c = self.config
        avail = c.fast_available
        full = p["width"] * p["height"] / 1e6
        small = first_pass(p, avail)
        n = len([x for x in p["sigmas"].split(",") if x.strip()]) - 1 if p["sigmas"] else p["steps"]
        kind = [sorted(x["id"] for x in p["loras"]), bool(p["ref"]), p["cfg"] > 1, p["cache"], c["preview"] == "tae", False]
        cost = (1.2 if p["loras"] else 1) * (1.25 if p["ref"] else 1) * (2 if p["cfg"] > 1 else 1)

        def stage(size: float, count: int, kind: list, before: float = 0.0) -> list:
            out = []
            for i in range(count):
                once = i == count - 1 or (i == 0 and p["sampler"] == "dpm++2s_a" and not p["init"])
                runs = 2 if p["sampler"] in TWICE and not once else 1
                units = size * (1 + size / 3) * cost * runs + (DECODE["tae"] * size if c["preview"] == "tae" else 0)
                out.append((kind, size, units + (0 if i else before)))
            return out
        if fast_active(p, avail):
            aw, ah = fast_align(p["width"], p["height"])
            half = (aw // 2) * (ah // 2) / 1e6
            return [stage(half, max(n, 1), kind)]
        if not small:
            return [stage(full, max(n, 1), kind)]
        size = small[0] * small[1] / 1e6
        pixels = not p["hires_upscaler"].startswith("Latent")  # made larger as a picture: decoded and read again in between
        between = DECODE[c["decoder"]] * size + ENCODE[c["decoder"]] * full if pixels else 0.0
        return [stage(size, max(n, 1), kind), stage(full, p["hires_steps"], [*kind[:-1], pixels], between)]

    def clock(self, p: dict, now: float = 0.0, cold=False, reference="", new_loras=False, tiled=False) -> Clock:
        return Clock(self, p, now, [cold, reference, bool(p["init"]), bool(p["mask"]), new_loras], tiled)

    def total(self, p: dict, tiled=False) -> float | None:
        """Seconds for a picture, with the engine running already; None when this computer has not shown it yet."""
        c = self.clock(p, reference="known" if p["ref"] else "", tiled=tiled)
        return None if c.doubt > UNSURE else sum(c.plan)


class Clock:
    """The time one picture still takes. Its parts: everything up to the end of the first step, the other steps, the finish."""

    def __init__(self, timing: Timing, p: dict, now: float, start: list, tiled: bool):
        c = timing.config
        self.timing, self.stages = timing, timing.steps(p)
        self.steps = [s for stage in self.stages for s in stage]
        self.size = p["width"] * p["height"] / 1e6
        seen = [timing.look("step", *stage[0][:2]) for stage in self.stages]
        self.doubt = seen[0][1]
        rate = [r or 1.0 for r, _ in seen]
        self.plan = [r * units for r, stage in zip(rate, self.stages) for _, _, units in stage]
        cold, reference, init, mask, new_loras = self.start = start
        guess = 0.02 + 0.13 * cold + 0.08 * new_loras + {"": 0, "known": 0.1, "new": 3.4 * p["ref_mp"]}[reference] \
            + init * (0.05 + (1 + mask) * ENCODE[c["decoder"]] * self.size)
        self.before = timing.look("start", start)[0] or guess * rate[0]
        self.plan[0] += self.before
        is_fast = fast_active(p, c.fast_available)
        if is_fast:
            aw, ah = fast_align(p["width"], p["height"])
            self.size = aw * ah / 1e6
        self.finish = [c["decoder"], tiled, is_fast] if is_fast else [c["decoder"], tiled]
        extra = (0.6 if p.get("face_fix", True) else 0.35) if is_fast else 0.0
        end = timing.look("end", self.finish, self.size)[0] or (DECODE[c["decoder"]] * (4 if tiled else 1) + extra) * rate[-1]
        self.plan.append(end * self.size)
        self.cold, self.since, self.at = cold, now, 0
        self.took: list[float] = []         # seconds, for the parts that are over
        self.spent = self.expected = 0.0    # the same added up, the latest counting most, and what was expected for them
        self.trust = 0.0 if self.doubt == math.inf else (self.plan[0] - self.before) * (0.15 / self.doubt) ** 2
        self.tiles = 0

    @property
    def pace(self) -> float:
        """How much longer than expected everything takes, going by the parts that are over."""
        return (self.trust + self.spent) / (self.trust + self.expected) if self.expected else 1.0

    def time(self, now: float) -> list[float] | None:
        """What left() needs: [seconds since the current part began, seconds expected for it, seconds expected for those
        after it, seconds of experience that say so]"""
        if self.doubt > UNSURE and not self.expected:
            return None
        if self.at == len(self.plan):  # it is being saved
            return [0.0, 0.05, 0.0, 0.0]
        pace, at = self.pace, self.at
        return [max(now - self.since, 0.0), max(self.plan[at] * pace, 0.05), sum(self.plan[at + 1:]) * pace,
                self.trust + self.spent * FADE]

    def reach(self, n: int, now: float) -> None:
        """The first n parts are over."""
        if n <= self.at:
            return
        took, parts = max(now - self.since, 0.001), self.plan[self.at:n]
        self.took += [took * x / sum(parts) for x in parts]
        # The first step of a cold start may include reading the model from the disk, which says nothing about the others:
        # it counts only as long as there is nothing better.
        if self.cold and self.at:
            self.cold, self.spent, self.expected = False, 0.0, 0.0
        if not self.cold or self.doubt > UNSURE:
            fade = FADE ** len(parts)
            self.spent, self.expected = self.spent * fade + took, self.expected * fade + sum(parts)
        self.at, self.since = n, now

    def see(self, state: dict, now: float) -> tuple[str, int, int, int] | None:
        """Follow the engine's own report. Returns what to show: (load, draw or decode, stage, steps done, steps in all)."""
        what, stage = state["stage"], state["pass"] or 0
        done, count = state["completed"] or 0, state["total"] or 0
        if not stage:
            return None
        stage = min(stage, len(self.stages))
        first = len(self.stages[0])
        before, all_ = first if stage > 1 else 0, len(self.stages[stage - 1])
        last = stage == len(self.stages)
        steps = len(self.steps)
        if what == "sampling" and count:
            self.reach(before + done * all_ // count, now)
        elif what in ("vae_decode", "vae_encode", "tiling", "encoding"):
            self.reach(before + all_, now)
        elif what == "loading" and last and self.at == steps - 1 and now - self.since > 0.5 * self.plan[self.at] * self.pace \
                and (self.at or self.doubt < math.inf):
            self.reach(steps, now)  # the decoder is read when the last step is over
        elif stage > 1:
            self.reach(before, now)
        if self.at < steps:
            return "draw", 2 if self.at >= first else 1, self.at - (first if self.at >= first else 0), \
                len(self.stages[1]) if self.at >= first else first
        if what == "tiling" and count > 1:
            self._tile(done, count, now)
            return "decode", stage, done, count
        return "decode", stage, 0, 0

    def _tile(self, done: int, count: int, now: float) -> None:
        """The finish in pieces: every one that is done tells more about the rest."""
        steps = len(self.steps)
        if not self.tiles:
            self.tiles, self.finish = count, [self.finish[0], True, *self.finish[2:]]
            self.plan[steps:] = [self.plan[steps] * self.pace / count] * count
            self.spent = self.expected = 0.0
            self.trust = self.plan[steps]
        self.reach(steps + min(done, self.tiles - 1), now)

    def learn(self, now: float, whole=True) -> None:
        """Keep what this picture took; whole: it is finished, and not given up halfway."""
        steps = len(self.steps)
        if whole:
            self.reach(len(self.plan), now)  # the parts nobody saw the end of share the time in proportion
        groups: dict[str, list[int]] = {}
        for i, (kind, size, _) in enumerate(self.steps[:len(self.took)]):
            groups.setdefault(f"{size} {kind}", []).append(i)
        for of in groups.values():
            kind, size, units = self.steps[of[0]]
            if of == [0] and self.start[0] and self.doubt <= UNSURE:
                continue  # it may include reading the model from the disk, and more is known already
            if len(of) > 1 and of[0] == 0:  # the first step cannot be told from what comes before it: go by the others
                rate = sum(self.took[i] for i in of[1:]) / sum(self.steps[i][2] for i in of[1:])
                if whole:
                    self.timing.learn("start", self.start, 1.0, max(self.took[0] - rate * units, 0.005))
            else:
                share = 1 - self.before / self.plan[0] if of[0] == 0 else 1
                rate = sum(self.took[i] for i in of) * share / sum(self.steps[i][2] for i in of)
            self.timing.learn("step", kind, size, rate)
        if whole:
            self.timing.learn("end", self.finish, self.size, sum(self.took[steps:]) / self.size)
        self.timing.save()
