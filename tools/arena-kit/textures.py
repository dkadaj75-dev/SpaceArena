"""Texture sets for the arena kit: one hard-surface trim sheet, plus lunar rock and ground, and Europa's ice.

    python tools/arena-kit/textures.py [ice]

Everything is drawn into a height field first; normals, occlusion, edge wear and
dirt are derived from it, so the maps can never disagree. The sheet repeats in
U. Its rows are listed in ROWS and are the contract `kit.py` maps UVs against.
Needs numpy and Pillow. Same input, same bytes out.
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SRC = os.path.join(ROOT, "tools", "lunar-rift", "textures-src")
OUT = os.path.join(ROOT, "content", "props", "textures", "kit")
W = 2048

# name -> (top, height) in pixels, from the top of the sheet.
ROWS = {
    "hull": (0, 512), "tech": (512, 512), "trim": (1024, 256), "deck": (1280, 256),
    "hazard": (1536, 128), "cable": (1664, 128), "light": (1792, 128), "plain": (1920, 128),
}

PAINT = np.array([0.56, 0.58, 0.60])
PAINT_WARM = np.array([0.60, 0.59, 0.56])
GRAPHITE = np.array([0.085, 0.092, 0.105])
STEEL = np.array([0.30, 0.315, 0.335])
ACCENT = np.array([0.78, 0.26, 0.035])
YELLOW = np.array([0.80, 0.47, 0.03])


def blur(a, sigma, wrap_y=False):
    """Gaussian blur, wrapping in x; edges held in y unless wrap_y."""
    pad = 0 if wrap_y else int(min(a.shape[0], sigma * 4 + 2))
    b = np.pad(a, ((pad, pad), (0, 0)), mode="edge") if pad else a
    fy = np.fft.fftfreq(b.shape[0])[:, None]
    fx = np.fft.rfftfreq(b.shape[1])[None, :]
    k = np.exp(-2 * (np.pi * sigma) ** 2 * (fx * fx + fy * fy))
    out = np.fft.irfft2(np.fft.rfft2(b) * k, s=b.shape)
    return out[pad:pad + a.shape[0]] if pad else out


def noise(rng, h, w, sigma, sy=None):
    n = blur(rng.standard_normal((h, w)), sigma, True)
    if sy:
        n = blur(np.repeat(rng.standard_normal((1, w)), h, 0) * 0.6 + n, sigma, True)
    return n / (np.abs(n).max() + 1e-9)


class Row:
    def __init__(self, name, seed, colour, rough=0.5, metal=0.0):
        self.h = ROWS[name][1]
        self.rng = np.random.default_rng(seed)
        self.Y, self.X = np.mgrid[0:self.h, 0:W].astype(np.float64)
        self.H = np.zeros((self.h, W))
        self.C = np.ones((self.h, W, 3)) * colour
        self.R = np.full((self.h, W), rough)
        self.M = np.full((self.h, W), metal)
        self.E = np.zeros((self.h, W, 3))
        self.wear = np.ones((self.h, W))

    def sdf(self, x, y, w, h, r=6.0, cut=0.0):
        """Signed distance to a rounded box (x wraps); `cut` chamfers its corners."""
        dx = np.abs((self.X + 0.5 - (x + w / 2) + W / 2) % W - W / 2)
        dy = np.abs(self.Y + 0.5 - (y + h / 2))
        qx, qy = dx - w / 2 + r, dy - h / 2 + r
        d = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r
        if cut:
            d = np.maximum(d, (dx + dy - (w / 2 + h / 2 - cut)) * 0.7071)
        return d

    def raise_(self, d, depth, bevel=3.0):
        self.H += depth * np.clip(-d / bevel + 0.5, 0, 1)

    def paint(self, d, colour, rough=None, metal=None, soft=1.0):
        a = np.clip(-d / soft + 0.5, 0, 1)
        self.C = self.C * (1 - a[..., None]) + np.asarray(colour) * a[..., None]
        if rough is not None:
            self.R = self.R * (1 - a) + rough * a
        if metal is not None:
            self.M = self.M * (1 - a) + metal * a

    def glow(self, d, colour):
        a = np.clip(-d + 0.5, 0, 1)[..., None]
        self.E = self.E * (1 - a) + np.asarray(colour) * a

    def bolts(self, x, y, w, h, inset=15, r=5.0):
        for bx in (x + inset, x + w - inset):
            for by in (y + inset, y + h - inset):
                d = self.sdf(bx - r, by - r, 2 * r, 2 * r, r)
                self.raise_(d - 2.5, -1.4, 2)
                self.raise_(d, 2.4, 2)
                self.paint(d, STEEL * 0.8, 0.42, 0.6)

    def panel(self, x, y, w, h, colour, gap=3.5, depth=5.0, cut=0.0, r=7.0, rough=0.5, bolt=True):
        """One plate standing proud of the dark seam round it."""
        d = self.sdf(x + gap, y + gap, w - 2 * gap, h - 2 * gap, r, cut)
        self.raise_(d, depth, 3.5)
        tint = 1 + self.rng.uniform(-0.075, 0.06)
        self.paint(d, colour * tint, rough + self.rng.uniform(-0.06, 0.06), 0.0)
        if bolt and min(w, h) > 70 and not cut:
            self.bolts(x + gap, y + gap, w - 2 * gap, h - 2 * gap)
        return d

    def inset(self, x, y, w, h, colour=GRAPHITE, depth=5.0, r=8.0, cut=0.0, rough=0.6):
        d = self.sdf(x, y, w, h, r, cut)
        self.raise_(d, -depth, 3)
        self.paint(d, colour, rough, 0.1)
        return d

    def louvres(self, x, y, w, h, pitch=14):
        self.inset(x, y, w, h, GRAPHITE * 0.6, 7)
        d = self.sdf(x + 6, y + 6, w - 12, h - 12, 3)
        saw = ((self.Y - y) % pitch) / pitch
        self.H += np.clip(-d, 0, 1) * saw * 6
        self.paint(np.maximum(d, (0.45 - saw) * pitch), STEEL * 0.55, 0.5, 0.5)

    def groove(self, x, y, w, h, depth=2.2):
        self.raise_(self.sdf(x, y, w, h, 1.2), -depth, 2)

    def stencil(self, x, y, text, size, colour, alpha=0.8):
        img = Image.new("L", (W, self.h), 0)
        ImageDraw.Draw(img).text((x, y), text, fill=255, font=ImageFont.load_default(size))
        a = (np.asarray(img) / 255.0 * alpha)[..., None]
        self.C = self.C * (1 - a) + np.asarray(colour) * a

    def finish(self, wear=1.0, dirt=1.0, ao_gain=0.16):
        """Heights -> normal and occlusion; then wear on edges and grime in seams."""
        rng, H = self.rng, self.H
        fine = noise(rng, self.h, W, 0.8) * 0.10 + noise(rng, self.h, W, 6) * 0.16
        Hn = blur(H, 0.7) + fine
        gx = (np.roll(Hn, -1, 1) - np.roll(Hn, 1, 1)) * 0.5
        gy = np.gradient(Hn, axis=0)
        s = 0.62
        n = np.stack([-gx * s, gy * s, np.ones_like(gx)], -1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        occ = sum(np.clip(blur(H, k) - H, 0, None) * g for k, g in ((3, 1.0), (9, 0.9), (26, 0.6)))
        ao = np.clip(1 - occ * ao_gain, 0.22, 1)
        edge = np.clip((H - blur(H, 2.2)) * 0.55, 0, 1)
        big, mid = noise(rng, self.h, W, 60), noise(rng, self.h, W, 9)
        chips = np.clip(edge * 1.6 * np.clip(mid * 2.2 + 0.35 + big * 0.5, 0, 1), 0, 1) * wear * self.wear
        self.C = self.C * (1 - 0.55 * chips[..., None]) + (STEEL * 1.5) * 0.55 * chips[..., None]
        self.M = np.maximum(self.M, chips * 0.55)
        streak = np.clip(noise(rng, self.h, W, 3.0, True) * 1.4, 0, 1)
        grime = np.clip((1 - ao) * 1.1 + streak * 0.10 + np.clip(big, 0, 1) * 0.07, 0, 1) * dirt
        self.C *= (1 - 0.42 * grime)[..., None]
        self.C *= (1 + 0.035 * mid + 0.04 * big)[..., None]
        self.R = np.clip(self.R + 0.16 * grime + 0.06 * mid - 0.10 * chips, 0.24, 0.95)
        return self.C, n, ao, self.R, self.M, self.E


def spans(rng, widths):
    widths = list(widths)
    rng.shuffle(widths)
    x = 0
    for w in widths:
        yield x, w
        x += w


def hull():
    r = Row("hull", 11, GRAPHITE * 0.5, 0.7)
    codes = iter(["B-07", "K2 LOX", "14", "SEC 03", "HE-3", "A-21", "09", "VENT"])
    for i, (x, w) in enumerate(spans(r.rng, [384, 256, 448, 320, 256, 384])):
        base = PAINT if i % 3 else PAINT_WARM
        kind = i % 6
        if kind == 0:
            r.panel(x, 0, w, 96, base)
            r.panel(x, 96, w, 320, base, cut=26)
            r.panel(x, 416, w, 96, STEEL, rough=0.45)
            d = r.sdf(x + 40, 150, w - 80, 212, 14, 22)
            r.raise_(d, -2.6, 3)
            r.louvres(x + w - 150, 262, 90, 74)
        elif kind == 1:
            r.panel(x, 0, w, 256, base)
            r.panel(x, 256, w, 256, base)
            r.groove(x + 24, 64, w - 48, 4)
            r.groove(x + 24, 448, w - 48, 4)
        elif kind == 2:
            r.panel(x, 0, w, 416, base, cut=34)
            r.panel(x, 416, w // 2, 96, base)
            r.panel(x + w // 2, 416, w - w // 2, 96, GRAPHITE * 1.6)
            r.inset(x + 60, 70, w - 120, 118, STEEL * 0.5, 4, 10, 16)
            r.panel(x + 72, 82, w - 144, 94, base, 2, 5, 12, bolt=False)
            r.groove(x + 30, 250, w - 60, 3)
            r.groove(x + 30, 330, w - 60, 3)
        elif kind == 3:
            r.panel(x, 0, w, 128, STEEL, rough=0.45)
            r.panel(x, 128, w, 256, base)
            r.panel(x, 384, w, 128, base)
            for k in range(4):
                r.inset(x + 46 + k * (w - 92) / 4, 420, (w - 92) / 4 - 18, 56, GRAPHITE * 0.7, 5, 14)
        elif kind == 4:
            r.panel(x, 0, w, 512, base, cut=30)
            d = r.sdf(x + 34, 34, w - 68, 444, 10, 22)
            r.raise_(d, 2.2, 4)
            r.groove(x + w / 2 - 2, 60, 4, 392)
        else:
            r.panel(x, 0, w, 192, base)
            r.panel(x, 192, w, 320, base)
            r.inset(x + 44, 244, w - 88, 26, GRAPHITE, 4, 12)
            r.paint(r.sdf(x + 14, 474, w - 28, 12, 3), ACCENT, 0.5)
        r.stencil(x + 34, 392 if kind in (1, 4) else 346, next(codes, "00"), 26, GRAPHITE * 1.2, 0.75)
    return r.finish()


def tech():
    r = Row("tech", 23, GRAPHITE * 0.45, 0.7)
    dark = GRAPHITE * 1.5
    for i, (x, w) in enumerate(spans(r.rng, [320, 256, 384, 256, 448, 384])):
        r.panel(x, 0, w, 64, STEEL * 0.8, rough=0.45, bolt=False)
        r.panel(x, 448, w, 64, STEEL * 0.8, rough=0.45, bolt=False)
        kind = i % 6
        if kind in (0, 3):
            r.panel(x, 64, w, 384, dark)
            r.louvres(x + 34, 104, w - 68, 304 if kind == 0 else 130, 16)
            if kind == 3:
                r.panel(x + 34, 258, w - 68, 150, STEEL * 0.7, 2, 6)
        elif kind in (1, 4):
            for k in range(int(w // 64)):
                px = x + 6 + k * 64
                t = np.clip(np.abs((r.X - px - 26 + W / 2) % W - W / 2) / 24, 0, 1)
                m = (r.Y > 66) & (r.Y < 446) & (t < 1)
                r.H += np.where(m, np.sqrt(1 - t * t) * 13, 0)
                r.paint(np.where(m, -1.0, 1.0), STEEL * (0.9 if k % 3 else 1.25), 0.4, 0.55)
            for y in (150, 330):
                r.panel(x + 2, y, w - 4, 34, dark * 1.3, 1, 15, bolt=False, r=4)
        elif kind == 2:
            r.panel(x, 64, w, 384, dark)
            for gy in range(3):
                for gx in range(3):
                    bw, bh = (w - 72) / 3, 104
                    bx, by = x + 36 + gx * bw, 92 + gy * 112
                    r.panel(bx, by, bw * r.rng.uniform(0.7, 0.95), bh * r.rng.uniform(0.6, 0.95),
                            STEEL * r.rng.uniform(0.45, 1.0), 3, r.rng.uniform(3, 11), r=5, bolt=False)
        else:
            r.panel(x, 64, w, 192, dark)
            r.panel(x, 256, w, 192, dark)
            d = r.sdf(x + w / 2 - 74, 86, 148, 148, 74)
            r.raise_(d, -8, 4)
            r.paint(d, GRAPHITE * 0.5, 0.6)
            ang = np.arctan2(r.Y - 160, (r.X - x - w / 2 + W / 2) % W - W / 2)
            blades = np.clip(np.cos(ang * 9) * 2, 0, 1)
            r.H += np.clip(-d - 8, 0, 1) * blades * 5
            r.inset(x + 40, 296, w - 80, 34, ACCENT * 0.8, 3, 5)
            r.louvres(x + 40, 348, w - 80, 74, 12)
    return r.finish(wear=0.8)


def trim():
    r = Row("trim", 31, GRAPHITE * 0.5, 0.7)
    for x, w in spans(r.rng, [512, 512, 512, 512]):
        r.panel(x, 0, w, 64, STEEL, rough=0.42, bolt=False)
        r.panel(x, 64, w, 128, PAINT)
        r.panel(x, 192, w, 64, STEEL, rough=0.42, bolt=False)
        r.paint(r.sdf(x + 4, 72, w - 8, 9, 1), ACCENT, 0.5)
        r.inset(x + 70, 112, w - 240, 44, GRAPHITE, 5, 20)
        for k in range(3):
            r.inset(x + w - 150 + k * 38, 112, 24, 44, GRAPHITE, 5, 10)
        for k in range(8):
            r.bolts(x + k * 64, 0, 64, 64, 32, 4)
            r.bolts(x + k * 64, 192, 64, 64, 32, 4)
    return r.finish()


def deck():
    r = Row("deck", 41, GRAPHITE * 0.45, 0.75)
    for i in range(8):
        x = i * 256
        r.panel(x, 0, 256, 256, np.array([0.17, 0.178, 0.19]) * (1.0 if i % 2 else 1.18), 3, 4, rough=0.52)
        if i % 4 == 3:
            r.louvres(x + 40, 40, 176, 176, 22)
        else:
            inner = r.sdf(x + 26, 26, 204, 204, 4) < 0
            u, v = (r.X + r.Y) % 32 - 16, (r.X - r.Y) % 32 - 16
            alt = ((r.X + r.Y) // 32 + (r.X - r.Y) // 32) % 2 == 0
            bar = np.where(alt, np.hypot(u / 11, v / 3.2), np.hypot(u / 3.2, v / 11))
            r.H += np.where(inner, np.clip(1.2 - bar, 0, 0.4) * 6, 0)
    return r.finish(wear=1.3, dirt=0.8)


def hazard():
    r = Row("hazard", 53, GRAPHITE, 0.55)
    r.raise_(r.sdf(-10, 6, W + 20, 116, 2), 4)
    stripe = ((r.X + r.Y) % 128) - 64
    r.paint(np.maximum(np.abs(stripe) - 32, np.abs(r.Y - 64) - 50), YELLOW, 0.5)
    for k in range(8):
        r.groove(k * 256 - 2, 0, 4, 128, 4)
    return r.finish(wear=1.6)


def cable():
    r = Row("cable", 61, GRAPHITE * 0.5, 0.7)
    for y, rad, c in ((22, 17, STEEL), (56, 14, ACCENT * 0.8), (84, 11, GRAPHITE * 2), (109, 13, STEEL * 1.2)):
        t = np.clip(np.abs(r.Y + 0.5 - y) / rad, 0, 1)
        r.H += np.where(t < 1, np.sqrt(1 - t * t) * rad * 0.7, 0)
        r.paint(np.abs(r.Y - y) - rad, c, 0.45, 0.3)
    for k in range(4):
        r.panel(k * 512 + 230, 2, 44, 124, STEEL * 0.8, 1, 15, bolt=False, r=4)
    return r.finish()


LIGHTS = {"white": (1.0, 0.95, 0.86), "amber": (1.0, 0.42, 0.05), "blue": (0.10, 0.50, 1.0), "red": (1.0, 0.09, 0.05)}


def light():
    r = Row("light", 71, GRAPHITE * 0.7, 0.6)
    for i, colour in enumerate(LIGHTS.values()):
        for k in range(8):
            d = r.sdf(k * 256 + 4, i * 32 + 4, 248, 24, 6)
            r.raise_(d, -2, 2)
            r.paint(d, np.asarray(colour) * 0.6 + 0.2, 0.3)
            r.glow(d + 1, colour)
    c, n, ao, rough, metal, e = r.finish(wear=0, dirt=0)
    return c, n, np.maximum(ao, 0.9), rough, metal, e


def plain():
    r = Row("plain", 83, PAINT, 0.5)
    r.wear[:] = 0
    for i, (c, rough, metal) in enumerate(((PAINT, 0.5, 0), (GRAPHITE * 1.4, 0.55, 0), (STEEL * 1.1, 0.4, 0.5), (ACCENT, 0.5, 0))):
        r.paint(r.sdf(-10, i * 32, W + 20, 32, 0), c, rough, metal, 0.01)
    return r.finish(wear=0, dirt=0.7)


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def save(name, a, quality=90, size=None):
    img = Image.fromarray(np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8))
    if size:
        img = img.resize((size, size), Image.LANCZOS)
    img.save(os.path.join(OUT, name), quality=quality, subsampling=0 if "normal" in name else 2, optimize=True)


def sheet(rows):
    c, n, ao, rough, metal, e = (np.concatenate([r[i] for r in rows], 0) for i in range(6))
    save("kit_albedo.jpg", srgb(c))
    save("kit_normal.jpg", n * 0.5 + 0.5, 92)
    save("kit_orm.jpg", np.stack([ao, rough, metal], -1), 88, 1024)
    save("kit_glow.jpg", srgb(e), 88, 1024)


def stone(name, source, tint, contrast, macro_from=None):
    """A Poly Haven CC0 set brought to one lunar grey, keeping its detail."""
    def load(kind, size=1024):
        return np.asarray(Image.open(os.path.join(SRC, f"{source}_{kind}_2k.jpg")).convert("RGB").resize((size, size), Image.LANCZOS)) / 255.0
    lum = linear(load("diff")) @ np.array([0.2126, 0.7152, 0.0722])
    lum = lum / blur(lum, 180, True)
    lum = np.clip(1 + (lum - 1) * contrast, 0.15, 2.4)
    save(f"{name}_albedo.jpg", srgb(lum[..., None] * np.asarray(tint)), 88)
    save(f"{name}_normal.jpg", load("nor"), 90)
    save(f"{name}_orm.jpg", np.stack([load("ao")[..., 0], np.clip(load("rough")[..., 0], 0.7, 1), np.zeros((1024, 1024))], -1), 85)


def ice():
    """Europa's ice: frost over glass, crazed with fine cracks. All of it invented, and it repeats without a seam."""
    n, rng = 1024, np.random.default_rng(1610)
    f = np.hypot(np.fft.fftfreq(n)[:, None] * n, np.fft.fftfreq(n)[None] * n)

    def field(low, high):
        """Smooth noise with nothing broader than `low` or finer than `high` waves across the tile."""
        a = np.fft.ifft2(np.fft.fft2(rng.normal(size=(n, n))) * np.exp(-(f / high) ** 2) * (1 - np.exp(-(f / low) ** 2))).real
        return a / a.std()
    crazed = sum(k * np.exp(-(field(2, w) / t) ** 2) for w, t, k in ((7, 0.018, 1.0), (13, 0.022, 0.7), (26, 0.03, 0.45)))
    crazed = np.clip(crazed, 0, 1)
    frost = np.clip(0.5 + 0.42 * field(2, 9) + 0.12 * field(8, 40), 0, 1)
    grain = field(60, 220)
    dents = field(5, 24)
    h = frost * (0.9 * grain + 1.2) + 1.6 * dents * (0.4 + 0.6 * frost) + 0.5 * field(24, 80) - 3.2 * crazed
    g = lambda axis: (np.roll(h, -1, axis) - np.roll(h, 1, axis)) / 2 * 0.17
    nrm = np.stack([-g(1), g(0), np.ones_like(h)], -1)
    nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
    tone = 0.56 * (1 + 0.10 * (frost - 0.5) + 0.028 * grain * frost + 0.10 * crazed)
    save("ice_albedo.jpg", srgb(tone[..., None] * np.array([0.90, 0.985, 1.05])), 88)
    save("ice_normal.jpg", nrm * 0.5 + 0.5, 88)
    rough = np.clip(0.30 + 0.42 * frost + 0.03 * grain + 0.2 * crazed, 0.2, 0.95)
    ao = np.clip(1 - 0.35 * crazed - 0.04 * np.maximum(-dents, 0), 0.4, 1)
    save("ice_orm.jpg", np.stack([ao, rough, np.zeros_like(rough)], -1), 85)


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    if sys.argv[1:] == ["ice"]:
        ice()
        sys.exit()
    with ProcessPoolExecutor(5) as pool:
        rows = [pool.submit(f) for f in (hull, tech, trim, deck, hazard, cable, light, plain)]
        stones = [pool.submit(stone, "rock", "rock_face_03", (0.235, 0.232, 0.228), 0.85),
                  pool.submit(stone, "ground", "aerial_ground_rock", (0.300, 0.296, 0.290), 0.7), pool.submit(ice)]
        sheet([r.result() for r in rows])
        for s in stones:
            s.result()
    for f in sorted(os.listdir(OUT)):
        print(f, os.path.getsize(os.path.join(OUT, f)) // 1024, "kB")
