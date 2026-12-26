"""Render the combat/UI sound set into content/sounds/sfx.

The direction is EVE Online / Elite Dangerous: weight below 120 Hz, dark tails,
a slow attack on anything electrical, no bright arcade zaps. Weapons, hits and
explosions are layered from real recordings (firearms, fireworks, struck metal,
debris) slowed down, with a real outdoor echo and several takes each; engine,
shield and console sounds are mostly synthesized.

    python tools/sounds/build_sounds.py [name ...]

With names, only those are rendered.

Needs numpy and ffmpeg on PATH. Sources are in `layers/` (all CC0, see its
README) plus AutocannonFire.wav / laser.ogg / Shield.ogg in content/sounds.
Output is deterministic (seeded noise), so a re-run only changes what was edited.

One-shots are stereo MP3 (iOS decodes no Ogg before 18.4). Loops are mono WAV:
MP3 pads its ends, which clicks at every loop seam.
"""
import subprocess
import sys
import zlib
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np

SR = 44100
LOOP_SR = 22050
ROOT = Path(__file__).resolve().parents[2]
SOUNDS = ROOT / "content" / "sounds"
OUT = SOUNDS / "sfx"
LAYERS = Path(__file__).resolve().parent / "layers"
rng = np.random.default_rng(7)


# --- building blocks ---------------------------------------------------------
def t(sec):
    return np.arange(int(sec * SR)) / SR


@lru_cache(maxsize=None)
def decode(name):
    path = SOUNDS / name if (SOUNDS / name).exists() else LAYERS / f"{name}.ogg"
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(float)
    return x / (np.abs(x).max() + 1e-9)


def load(name, rate=1.0, sec=None):
    """A mono layer, resampled by `rate` (0.5 = an octave down, twice as long)."""
    x = decode(name)
    x = np.interp(np.arange(0, len(x) - 1, rate), np.arange(len(x)), x)
    return fade(x[: int(sec * SR)], out=0.05) if sec else x


def fade(x, inn=0.002, out=0.02):
    x = x.copy()
    a, b = min(len(x), int(inn * SR)), min(len(x), int(out * SR))
    x[:a] *= np.linspace(0, 1, a)
    x[len(x) - b:] *= np.linspace(1, 0, b)
    return x


def band(x, lo=0.0, hi=SR / 2, order=2):
    """Zero-phase band limit with Butterworth-shaped skirts."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    g = 1 / np.sqrt(1 + (f / hi) ** (2 * order))
    if lo > 0:
        g = g * (1 - 1 / np.sqrt(1 + (f / lo) ** (2 * order)))
    return np.fft.irfft(np.fft.rfft(x) * g, len(x))


def sweep_lp(x, f0, f1, curve=1.0):
    """Low-pass whose cutoff glides f0 -> f1 (overlap-add)."""
    n, hop = 1024, 256
    win = np.hanning(n + 1)[:n]
    pad = np.concatenate([np.zeros(n), x, np.zeros(n)])
    out = np.zeros(len(pad))
    f = np.fft.rfftfreq(n, 1 / SR)
    for i in range(0, len(pad) - n, hop):
        p = np.clip((i - n / 2) / max(1, len(x)), 0, 1) ** curve
        fc = f0 * (f1 / f0) ** p
        out[i:i + n] += np.fft.irfft(np.fft.rfft(pad[i:i + n] * win) / np.sqrt(1 + (f / fc) ** 4), n) * win
    return out[n:n + len(x)] / 1.5


def noise(sec):
    return rng.standard_normal(int(sec * SR)) * 0.3


def tone(sec, f0, f1=None, curve=6.0):
    """Sine gliding f0 -> f1; most of the glide happens early, like a real impact."""
    x = t(sec)
    f1 = f0 if f1 is None else f1
    f = f1 + (f0 - f1) * np.exp(-curve * x / sec)
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def decay(x, tau, attack=0.002):
    s = np.arange(len(x)) / SR
    return x * np.exp(-s / tau) * np.minimum(1, s / attack)


def swell(x, up, down):
    s = np.arange(len(x)) / SR
    total = len(x) / SR
    return x * np.sin(np.pi / 2 * np.clip(s / up, 0, 1)) ** 2 * np.sin(np.pi / 2 * np.clip((total - s) / down, 0, 1)) ** 2


def modal(sec, partials, tau):
    """Struck plate: inharmonic partials, higher ones dying sooner."""
    base = partials[0]
    return sum(decay(tone(sec, f), tau * (base / f) ** 0.7) / (i + 1) ** 0.5 for i, f in enumerate(partials))


def mix(*layers):
    """(signal, gain, start seconds) tuples summed onto one timeline."""
    layers = [(l + (0.0,))[:3] for l in layers]
    out = np.zeros(max(len(x) + int(at * SR) for x, _, at in layers))
    for x, g, at in layers:
        i = int(at * SR)
        out[i:i + len(x)] += x * g
    return out


def drive(x, amount):
    """Soft saturation. Adds the harmonics that let a sub be heard on phone speakers."""
    peak = np.abs(x).max() + 1e-9
    return np.tanh(x / peak * amount) / np.tanh(amount) * peak


def space(x, wet, sec, dark=1800, predelay=0.012):
    """Mono dry in the centre plus a wide, darkening tail -> stereo."""
    n = int(sec * SR)
    s = np.arange(n) / SR
    out = []
    for _ in range(2):
        ir = sweep_lp(rng.standard_normal(n) * np.exp(-s * 6.9 / sec), dark, dark * 0.22)
        ir /= np.sqrt((ir ** 2).sum())
        m = len(x) + n
        size = 1 << (m - 1).bit_length()
        tail = np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:m]
        d = int(predelay * SR)
        y = np.zeros(m + d)
        y[: len(x)] += x
        y[d:] += tail * wet
        out.append(y)
    return np.stack(out)


def hp(x, lo):
    return band(x, lo)


def outdoors(x, wet, sec, dark):
    """Real space: distant gunshots are near-perfect impulse responses, so their
    echoes, one mix per ear, stand in for the synthetic tail `space` makes."""
    a, b = (load(n, 0.8)[int(0.04 * SR):] for n in ("far_1", "far_4"))
    n = min(len(a), len(b), int(sec * SR))
    m = len(x) + n
    size = 1 << (m - 1).bit_length()
    out = []
    for ir in (0.8 * a[:n] + 0.35 * b[:n], 0.35 * a[:n] + 0.8 * b[:n]):
        ir = band(ir, 70, dark) * np.exp(-np.arange(n) / SR * 4.5 / sec)
        ir = fade(ir, 0.004, 0.1) / np.sqrt((ir ** 2).sum())
        y = np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:m] * wet
        y[: len(x)] += x
        out.append(y)
    return np.stack(out)


def freeze(names, sec, rate, lo, hi):
    """A steady drone with a recording's own spectrum; periodic, so it loops cleanly."""
    n = int(sec * SR)
    spec = 0
    for name in names:
        x = load(name, rate)
        m = np.abs(np.fft.rfft(x, 1 << 16))
        m = np.convolve(m, np.ones(5) / 5, "same")
        spec = spec + np.interp(np.fft.rfftfreq(n, 1 / SR), np.fft.rfftfreq(1 << 16, 1 / SR), m) / m.max()
    x = band(np.fft.irfft(spec * np.exp(2j * np.pi * rng.random(len(spec))), n), lo, hi)
    return x / x.std()


def grains(name, sec, count, lo, hi):
    """Short recorded snaps scattered around the loop, wrapping past its end."""
    src, n = band(load(name, 0.7), lo, hi), int(sec * SR)
    out = np.zeros(n)
    for _ in range(count):
        k = int(rng.uniform(0.03, 0.12) * SR)
        a = rng.integers(0, len(src) - k)
        g = src[a:a + k] * np.hanning(k) * rng.uniform(0.2, 1)
        np.add.at(out, (rng.integers(n) + np.arange(k)) % n, g)
    return out / out.std()


def periodic_noise(sec, lo, hi, order=2):
    """Noise built in the frequency domain: its end meets its start exactly."""
    n = int(sec * SR)
    f = np.fft.rfftfreq(n, 1 / SR)
    g = 1 / np.sqrt(1 + (f / hi) ** (2 * order)) * (1 - 1 / np.sqrt(1 + (f / max(lo, 1)) ** (2 * order)))
    x = np.fft.irfft(g * np.exp(2j * np.pi * rng.random(len(f))), n)
    return x / x.std()


def loop_tone(sec, f, phase=0.0):
    """Sine snapped to a whole number of cycles so the loop has no seam."""
    return np.sin(2 * np.pi * (round(f * sec) / sec * t(sec) + phase))


def loop_layer(name, sec, rate=1.0):
    """A recorded texture made seamless by crossfading its end into its start."""
    x = load(name, rate)
    n, c = int(sec * SR), int(0.5 * SR)
    x = np.tile(x, 1 + (n + c) // len(x)) if len(x) < n + c else x
    y = x[:n].copy()
    w = np.sin(np.pi / 2 * np.linspace(0, 1, c))
    y[:c] = y[:c] * w + x[n:n + c] * w[::-1]
    return y / y.std()


# --- one-shots: (stereo signal, target loudness dBFS) --------------------------
def laser_fire(v):
    # A struck guy-wire is the classic film blaster; here it rides on a real rifle shot.
    # Fired up to 5x a second: heavy front, short tail.
    wire = [("spring_07", 0.62), ("spring_02", 0.9), ("spring_07", 0.55), ("spring_08", 0.7)][v]
    return outdoors(mix(
        (hp(load(f"crack_{v + 1}", 0.6, 0.35), 90), 0.7),
        (load(f"heavy_close_{v + 1}", 0.62, 0.5), 0.75),
        (decay(load(f"boom_{v % 3 + 1}", 0.7, 0.4), 0.13), 0.6),
        (decay(band(load(*wire), 120, 3400), 0.11), 0.6),
        (sweep_lp(load("laser.ogg", 0.6 + 0.03 * v), 3600, 600), 0.32),
    ), 0.5, 0.7, 2600), -12.5


def kinetic_fire(v):
    # Up to 8x a second: almost no tail, or the burst turns to mush.
    return outdoors(mix(
        (load(f"rifle_close_{v + 1}", 0.74, 0.3), 1.0),
        (decay(load(f"boom_{v % 3 + 1}", 0.85, 0.25), 0.07), 0.55),
        (decay(load(f"slam_0{(2, 3, 4, 7)[v]}", 0.9, 0.2), 0.05), 0.35),
        (decay(band(load("AutocannonFire.wav", 0.86, 0.25), 0, 2600), 0.1), 0.3),
        (decay(hp(load("metal_hit_03", 1.1, 0.2), 500), 0.05), 0.12, 0.035),
    ), 0.35, 0.4, 2200), -11.5


def missile_fire(v):
    # Clamp release, launch charge, then a motor burning away from the ship.
    motor = np.concatenate([load("crackle", 0.42), load("fizz", 0.4)])
    motor = motor[: int(2.4 * SR)]
    env = np.sqrt(np.convolve(motor ** 2, np.hanning(2600) / 1300, "same"))
    motor = sweep_lp(motor / (env + 0.02) * 0.25, 3800, 320, 0.6)  # a steady burn, not a firework's pops
    return outdoors(mix(
        (load("slam_03", 0.6), 0.55),
        (load(f"shotgun_{v + 1}", 0.5, 1.4), 0.8, 0.05),
        (load(f"boom_{v + 2}", 0.55, 1.2), 0.7, 0.05),
        (swell(motor, 0.12, 1.7), 0.9, 0.06),
        (decay(band(load("thrusterFire_003", 0.8, 2.2), 90, 900), 0.8, 0.1), 0.4, 0.06),
    ), 0.6, 1.8, 2000), -14.5


def hit_thud(v):
    # Heard through the hull: plate taking the blow, then loose things rattling.
    plate = ("metal_08", "metal_09", "metal_12")[v]
    return outdoors(mix(
        (band(load(plate, 0.55), 0, 1900), 0.8),
        (load(("slam_02", "slam_03", "hit_02")[v], 0.6), 0.9),
        (decay(load(f"boom_{v + 1}", 0.6, 0.6), 0.16), 0.7),
        (band(load(("metal_falling_01", "falling_05", "metal_falling_02")[v], 0.7), 150, 2200), 0.16, 0.12),
    ), 0.3, 0.7, 1200), -14.5


def shield_hit(v):
    # The round bursting on the field, and the field ringing with it.
    return outdoors(mix(
        (band(load(f"cannon_0{(1, 2, 4)[v]}", 0.8, 0.6), 80, 2200), 0.7),
        (decay(load(("gong_02", "gong_01", "metal_07")[v], (0.7, 0.42, 0.6)[v]), 0.3), 0.45),
        (decay(band(load("glass_breaking_04", 0.3), 300, 2600), 0.25), 0.22, 0.015),
        (decay(load("forceField_002", 0.9), 0.16), 0.22),
    ), 0.5, 0.9, 2600), -16.5


def shield_up():
    field = load("Shield.ogg", 0.8)
    return space(mix(
        (swell(field, 0.25, 0.5), 0.6),
        (swell(tone(1.3, 38, 82, 2.0), 0.45, 0.6), 0.6),
        (swell(tone(1.2, 196), 0.5, 0.6), 0.14, 0.1),
        (swell(tone(1.2, 294.5), 0.6, 0.5), 0.10, 0.15),
        (swell(band(noise(1.2), 500, 2400), 0.5, 0.6), 0.16),
    ), 0.5, 1.3, 2200), -17.5


def shield_down():
    field = sweep_lp(load("Shield.ogg", 1.0)[::-1].copy(), 2400, 200)
    return space(mix(
        (fade(field, 0.01, 0.4), 0.55),
        (decay(tone(1.1, 230, 44, 3.5), 0.4, 0.02), 0.65),
        (decay(tone(0.9, 345, 66, 3.5), 0.25, 0.02), 0.16),
    ), 0.45, 1.1, 1300), -17.5


def tether_fire():
    # A cable going taut and being dragged down, with arcing over it.
    arc = band(load("crackle", 0.5, 1.6), 250, 2200)
    return outdoors(mix(
        (sweep_lp(load("spring_02", 0.42, 1.7), 2600, 300), 0.8),
        (decay(load("gong_01", 0.3, 1.7), 0.7, 0.05), 0.5),
        (decay(arc, 0.5, 0.05), 0.45),
        (decay(load("boom_3", 0.5, 0.9), 0.3), 0.5),
    ), 0.5, 1.2, 1800), -16.5


def repair_pulse():
    chord = sum(swell(tone(1.5, f), 0.5, 0.8) * g for f, g in ((110, 1), (164.8, 0.7), (220, 0.5), (329.6, 0.28)))
    return space(mix((chord, 0.4), (swell(band(noise(1.4), 700, 2800), 0.6, 0.7), 0.12)), 0.6, 1.5, 2200), -18.5


def boost_engage():
    burn = sweep_lp(load("thrusterFire_001", 0.75, 2.0), 700, 1900, 0.5)
    return space(drive(mix(
        (decay(tone(0.7, 95, 34), 0.24), 1.0),
        (decay(load("lowFrequency_explosion_001", 0.8), 0.3), 0.55),
        (decay(band(burn, 100), 0.6, 0.1), 1.8),
    ), 1.6), 0.35, 1.3, 1100), -15.5


def flares():
    """A salvo kicked out of its tubes, four beats of it, and the magnesium burning off behind the ship."""
    burn = np.concatenate([load("fizz", 0.7), load("crackle", 0.8), load("fizz", 0.6)])[: int(2.6 * SR)]
    env = np.sqrt(np.convolve(burn ** 2, np.hanning(2600) / 1300, "same"))
    burn = sweep_lp(burn / (env + 0.03) * 0.25, 7000, 900, 0.7)
    beats = []
    for i in range(4):
        gain, at = 0.95 - 0.12 * i, 0.11 * i + 0.006 * (i % 2)
        beats += [
            (decay(tone(0.35, 150 - 9 * i, 48), 0.07), 1.0 * gain, at),
            (decay(band(load(f"shotgun_{i % 2 + 1}", 0.85 + 0.04 * i, 0.5), 120, 3800), 0.06), 0.9 * gain, at),
            (decay(load("slam_03", 1.3 + 0.05 * i, 0.3), 0.05), 0.35 * gain, at),
            (decay(band(noise(0.5), 1800, 9000), 0.09, 0.004), 0.55 * gain, at + 0.015),
        ]
    return outdoors(mix(*beats, (swell(burn, 0.18, 2.0), 0.55, 0.05)), 0.4, 1.4, 2400), -16


def boost_disengage():
    return space(mix(
        (decay(sweep_lp(noise(1.0), 1500, 140), 0.3, 0.02), 0.9),
        (decay(tone(0.9, 85, 32, 3), 0.3, 0.02), 0.7),
    ), 0.35, 0.9, 900), -18.5


def scatter(names, count, span, rate, lo, hi):
    """Debris: many small recorded hits thrown across time and the stereo field, thinning out."""
    out = np.zeros((2, int((span + 1.5) * SR)))
    for _ in range(count):
        x = band(load(names[rng.integers(len(names))], rate * rng.uniform(0.75, 1.3), 1.2), lo, hi)
        at, side = int(span * rng.random() ** 1.8 * SR), rng.uniform(0.15, 0.85)
        gain = rng.uniform(0.3, 1) * (1 - 0.8 * at / (span * SR))
        out[0, at:at + len(x)] += x * gain * np.sqrt(1 - side)
        out[1, at:at + len(x)] += x * gain * np.sqrt(side)
    return out


METAL_DEBRIS = ["metal_falling_01", "metal_falling_02", "metal_hit_02", "falling_01", "falling_04", "breaking_03", "metal_04"]
ROCK_DEBRIS = ["rock_breaking_01", "rock_falling_01", "rock_falling_03", "falling_05"]


def blast(v, scale, sec, debris, count, debris_gain):
    """Several real detonations slowed down together. Smaller `scale` = bigger blast."""
    near = (("cannon_01", "cannon_04", "cannon_02"), ("cannon_02", "bang_04", "cannon_01"), ("bang_03", "cannon_01", "bang_10"))[v]
    body = mix(
        (hp(load(f"heavy_close_{v + 1}", scale * 1.1, 0.5), 60), 0.45),
        (load(near[0], scale), 0.9),
        (load(near[1], scale * 0.75), 0.8, 0.035),
        (load(near[2], scale * 0.55), 0.7, 0.11),
        (load(f"boom_{v + 1}", scale * 0.62, sec), 1.1, 0.01),
        (swell(load(f"far_{v + 1}", scale * 0.7, sec), 0.02, sec * 0.7), 0.7, 0.05),
        # Fire: a long crackle burning down under the echo.
        (swell(sweep_lp(load("crackle", 0.4, sec), 2600, 240), 0.1, sec * 0.8), 0.35, 0.08),
    )
    out = outdoors(body, 0.75, sec, 1900)
    bits = scatter(debris, count, sec * 0.7, 0.62, 140, 3000) * debris_gain * np.abs(body).max()
    at = int(0.12 * SR)
    n = max(out.shape[1], bits.shape[1] + at)
    out = np.pad(out, ((0, 0), (0, n - out.shape[1])))
    out[:, at:at + bits.shape[1]] += bits
    return out


def explosion_light(v):
    return blast(v, 0.8, 1.5, METAL_DEBRIS, 7, 0.16), -14.5


def explosion_ship(v):
    return blast(v, 0.58, 2.6, METAL_DEBRIS, 14, 0.15), -13


def explosion_heavy(v):
    first, second = blast(v, 0.44, 3.4, METAL_DEBRIS, 22, 0.14), blast(1 - v, 0.55, 2.6, METAL_DEBRIS, 8, 0.12)
    at = int((0.42 + 0.13 * v) * SR)  # the reactor going after the hull
    n = max(first.shape[1], at + second.shape[1])
    out = np.zeros((2, n))
    out[:, : first.shape[1]] += first
    out[:, at:at + second.shape[1]] += second * 0.7
    return out, -12.5


def explosion_rock(v):
    return blast(v, 0.72, 1.4, ROCK_DEBRIS, 16, 0.4), -15


def launch_thrust():
    s = t(3.0)
    roar = sweep_lp(loop_layer("thrusterFire_001", 3.0, 0.7) * 0.25, 220, 1500)
    ramp = np.sin(np.pi / 2 * np.clip(s / 1.3, 0, 1)) ** 2 * np.clip((3.0 - s) / 1.4, 0, 1) ** 1.5
    spool = tone(3.0, 42, 128, 2.2)
    return space(drive(mix(
        (roar * ramp, 1.1),
        (spool * ramp, 0.7),
        (tone(3.0, 84, 256, 2.2) * ramp, 0.18),
        (decay(load("impactMetal_001", 0.55), 0.3), 0.7),
    ), 1.6), 0.4, 1.5, 1000), -14.5


# Console sounds: quiet, low, rounded. Information, not reward jingles.
def ui(notes, sec=0.5, wet=0.3, loud=-21.0):
    """(freq, start, tau) notes, each a sine with a faint octave and a soft contact click."""
    layers = []
    for f, at, tau in notes:
        layers += [(decay(tone(sec, f), tau, 0.006), 0.5, at),
                   (decay(tone(sec, f * 2.003), tau * 0.6, 0.006), 0.11, at),
                   (decay(band(noise(0.03), 400, 2600), 0.004, 0.001), 0.35, at)]
    return space(mix(*layers), wet, 0.7, 2400), loud


def lock_acquired():
    return ui([(523, 0, 0.05), (784, 0.085, 0.13)], loud=-20)


def lock_lost():
    return ui([(523, 0, 0.05), (349, 0.085, 0.13)], loud=-21.5)


def fire_blocked():
    return ui([(196, 0, 0.045), (165, 0.1, 0.07)], loud=-20)


def kill_confirm():
    x, _ = ui([(220, 0, 0.35), (330, 0.09, 0.4), (440, 0.18, 0.5)], 1.3, 0.55)
    sub = decay(tone(0.8, 90, 44), 0.25) * 0.45
    x[:, : len(sub)] += sub
    return x, -18


def boundary_warn():
    return ui([(233, 0, 0.11), (175, 0.17, 0.11), (233, 0.42, 0.11), (175, 0.59, 0.13)], 0.6, 0.3, -18.5)


def countdown_tick():
    return ui([(294, 0, 0.09)], loud=-19.5)


def countdown_go():
    x, _ = ui([(294, 0, 0.3), (440, 0.02, 0.45), (587, 0.04, 0.5)], 1.4, 0.5)
    sub = decay(tone(1.2, 110, 40), 0.35) * 0.8
    x[:, : len(sub)] += sub
    return x, -16.5


def hangar_countdown_tick():
    x, loud = ui([(147, 0, 0.12)], loud=-18.5)
    clank = decay(load("impactMetal_004", 0.6), 0.09) * 0.3
    x[:, : len(clank)] += clank
    return x, loud


def hangar_countdown_go():
    clank = load("impactMetal_003", 0.5)
    return space(mix((clank, 0.6), (swell(tone(1.4, 147), 0.1, 1.1), 0.3), (swell(tone(1.4, 220), 0.15, 1.1), 0.2)),
                 0.6, 1.6, 1300), -16.5


# --- loops ---------------------------------------------------------------------
def engine_hum():
    """Always-on reactor/cockpit drone; the game bends its pitch with throttle."""
    n = 8.0
    beat = 1 + 0.12 * loop_tone(n, 0.25) + 0.07 * loop_tone(n, 0.625, 0.3)
    core = sum(loop_tone(n, f, p) * g for f, p, g in
               ((41, 0, 1), (41.5, .4, .7), (82.25, .1, .6), (123.5, .7, .34), (165, .2, .2), (247, .5, .1), (330.5, .9, .05)))
    air = periodic_noise(n, 90, 420) * 0.3
    return (core * beat + air + loop_layer("spaceEngineLow_002", n, 0.9) * 0.35), -20


def engine_thrust():
    """The roar on top of the hum, faded in by throttle and boost."""
    n = 6.0
    flutter = 1 + 0.16 * band(np.tile(periodic_noise(n, 1, 9), 3), 0, 9)[int(n * SR):int(2 * n * SR)]
    body = periodic_noise(n, 45, 240) + periodic_noise(n, 200, 900) * 0.32
    return (body * flutter + loop_layer("thrusterFire_003", n, 0.7) * 0.4), -19


def beam_fire():
    n = 4.0
    am = 1 + 0.2 * loop_tone(n, 11) + 0.12 * loop_tone(n, 17.5, 0.3)
    hum = freeze(["gong_02", "spring_05", "boom_1"], n, 0.5, 45, 700)
    ring = freeze(["gong_01", "spring_07"], n, 0.6, 250, 2200)
    core = loop_tone(n, 55) + 0.6 * loop_tone(n, 110, 0.2) + 0.3 * loop_tone(n, 165.5, 0.6)
    return (hum * 0.9 + core * 0.45 + ring * 0.3) * am + grains("crackle", n, 70, 300, 3200) * 0.4, -16


# --- the Solo mission's rift ------------------------------------------------------
# Struck gongs, collapsing rubble and far-off detonations, slowed until they lose
# their pitch, and played backwards wherever something is being pulled in.
def backwards(x, attack=0.01):
    return fade(x[::-1].copy(), 0.4, attack)


def rift_stir():
    """Something is there. Nothing has happened yet."""
    n = 6.0
    groan = freeze(["gong_02", "slam_03"], n, 0.22, 28, 420)
    return space(mix(
        (swell(groan, 3.2, 1.8) * 0.2, 1.0),
        (swell(tone(n, 31, 44, 1.0), 3.5, 1.5), 0.8),
        (backwards(load("gong_01", 0.35, 4.6)), 0.5, 0.6),
        (swell(band(load("rock_falling_03", 0.3, 5), 90, 1400), 2.0, 2.5), 0.35, 0.8),
    ), 0.8, 3.0, 900), -17


def rift_open():
    """The pull, one beat of nothing, then the ground hearing about it."""
    pull = mix(
        (backwards(load("gong_02", 0.3, 3.2)), 0.9),
        (backwards(load("boom_2", 0.35, 3.2)), 0.7),
        (swell(tone(3.2, 190, 38, 1.6), 2.6, 0.1), 0.45),
    )
    hit = mix(
        (load("lowFrequency_explosion_001", 0.5), 1.0),
        (load("boom_4", 0.4, 4.5), 1.0, 0.02),
        (decay(tone(5.0, 58, 21, 3), 1.6, 0.02), 1.1),
        (swell(load("gong_01", 0.22, 6), 0.05, 4.5), 0.75, 0.05),
        (swell(freeze(["gong_02", "spring_05"], 6.0, 0.25, 30, 600), 0.6, 4.5) * 0.2, 0.7),
        (swell(band(load("rock_breaking_01", 0.35, 5), 80, 1500), 0.3, 3.5), 0.4, 0.5),
    )
    return space(drive(mix((pull, 0.75), (hit, 1.0, 3.35)), 1.5), 0.8, 4.0, 1100), -13


def rift_pass():
    """A hull breaking the surface: a wet slap, then the note it leaves ringing."""
    return space(drive(mix(
        (backwards(load("boom_3", 0.6, 0.7), 0.004), 0.7),
        (load("lowFrequency_explosion_001", 0.75, 2.0), 0.9, 0.66),
        (decay(tone(1.8, 120, 30, 5), 0.5), 0.9, 0.66),
        (swell(load("gong_02", 0.4, 2.6), 0.03, 2.2), 0.5, 0.68),
        (sweep_lp(load("slam_07", 0.5, 1.2), 1800, 200), 0.5, 0.66),
    ), 1.5), 0.6, 2.2, 1200), -15.5


def rift_shut():
    """Everything it let out, taken back. It ends on silence, not on an echo."""
    pull = mix(
        (backwards(load("gong_01", 0.25, 3.2), 0.004), 1.0),
        (backwards(load("boom_1", 0.3, 3.2), 0.004), 0.9),
        (swell(freeze(["gong_02", "slam_02"], 3.2, 0.3, 30, 700), 3.0, 0.05) * 0.2, 0.9),
        (swell(tone(3.2, 26, 150, 1.0), 3.0, 0.03), 0.6),
    )
    return space(drive(mix((pull, 1.0), (decay(tone(2.4, 70, 18, 4), 0.7, 0.004), 1.2, 3.2),
                           (load("lowFrequency_explosion_001", 0.4, 2.4), 0.8, 3.2)), 1.5), 0.35, 1.6, 700), -14


def anchor_fall():
    """An anchor breaks: its beam snaps, the core goes in on itself, and then the blades come down."""
    crack = mix((decay(band(noise(0.7), 700, 9000), 0.05, 0.001), 0.9), (load("boom_4", 0.8, 2.5), 0.8),
                (load("glass_breaking_04", 0.5, 2.0), 0.5), (decay(tone(2.4, 95, 27, 5), 0.6, 0.004), 1.0))
    snap = decay(tone(1.2, 2600, 90, 3) * (1 + 0.5 * np.sin(2 * np.pi * 71 * t(1.2))), 0.24, 0.002)
    groan = swell(freeze(["gong_02", "slam_02"], 3.4, 0.32, 40, 900), 0.5, 2.4) * 0.2
    out = space(mix((crack, 1.0), (snap, 0.35), (groan, 0.8, 0.25)), 0.4, 2.8)
    falling = scatter(ROCK_DEBRIS, 16, 2.2, 0.6, 60, 3500) * 0.5
    i = int(0.5 * SR)
    n = min(falling.shape[1], out.shape[1] - i)
    out[:, i:i + n] += falling[:, :n]
    return out, -14


def ring_strike():
    """The ring's light finds the ship: a crack of heat, and the hull ringing with it."""
    snap = decay(band(noise(0.5), 1200, 9000), 0.04, 0.001)
    burn = swell(band(noise(1.3), 500, 3800) * (1 + 0.6 * np.sin(2 * np.pi * 63 * t(1.3))), 0.03, 1.1)
    hull = decay(load("gong_02", 0.62, 1.6), 0.5, 0.003)
    return space(drive(mix((snap, 0.8), (burn, 0.55), (hull, 0.7), (decay(tone(1.1, 180, 42, 5), 0.3, 0.002), 0.9), (decay(tone(0.9, 3100, 700, 4), 0.16, 0.002), 0.18)), 1.6), 0.35, 1.6, 2400), -14.5


def ice_crack():
    """A mile of ice lets go: the shot of it, the note running away through the sheet, and what comes down."""
    # In thick ice the high end of a crack arrives first: it falls through the scale like a struck wire.
    s = t(0.9)
    wire = np.sin(2 * np.pi * np.cumsum(5200 * np.exp(-s * 9) + 130) / SR) * np.exp(-s * 6)
    shot = mix((decay(band(noise(0.6), 500, 8000), 0.045, 0.001), 1.0), (load("boom_4", 0.7, 3.0), 0.9), (load("glass_breaking_04", 0.38, 2.6), 0.55), (decay(tone(2.6, 82, 24, 5), 0.7, 0.003), 1.1))
    out = space(drive(mix((shot, 1.0), (wire, 0.30, 0.02), (wire[::1] * 0.6, 0.18, 0.21), (swell(band(load("rock_breaking_01", 0.45, 3.2), 70, 2600), 0.1, 2.6), 0.6, 0.12)), 1.3), 0.5, 2.6, 2600)
    falling = scatter(ROCK_DEBRIS, 14, 1.8, 0.8, 90, 5200) * 0.45
    i = int(0.3 * SR)
    n = min(falling.shape[1], out.shape[1] - i)
    out[:, i:i + n] += falling[:, :n]
    return out, -14


def voice(points, sec, bright=1500.0):
    """Something very large, singing: a note that slides through `points`, (seconds, hertz)."""
    s = t(sec)
    f = np.exp(np.interp(s, [p[0] for p in points], np.log([p[1] for p in points])))
    k_ = int(0.18 * SR)
    f = np.convolve(np.pad(f, k_, mode="edge"), np.hanning(2 * k_ + 1) / np.hanning(2 * k_ + 1).sum(), "valid") * (1 + 0.012 * np.sin(2 * np.pi * 4.3 * s) * np.clip(s - 0.5, 0, 1))
    turn = 2 * np.pi * np.cumsum(f) / SR
    body = sum(np.sin(k * turn + 0.4 * np.sin(turn * 0.5)) / k ** 1.25 / (1 + (k * f / bright) ** 2) for k in range(1, 9))
    breath = band(noise(sec), 200, 900) * 0.35
    return swell(body + breath * (0.5 + 0.5 * np.sin(turn * 0.25)), min(0.6, sec / 4), sec * 0.45)


def ice_deep():
    """What lives under the ice goes by beneath it, and says one thing."""
    low = swell(tone(9.5, 37) + 0.6 * tone(9.5, 37.3) + 0.35 * tone(9.5, 55.4), 2.6, 4.0)
    call = voice([(0, 92), (0.9, 138), (2.2, 124), (3.4, 185), (4.6, 82)], 4.8)
    reply = voice([(0, 185), (0.8, 247), (2.4, 139), (3.4, 123)], 3.6, 1100)
    groan = swell(freeze(["gong_02", "spring_05"], 8.5, 0.2, 40, 700), 2.0, 4.0) * 0.12
    return space(mix((low, 0.9), (groan, 0.8, 0.3), (call, 0.8, 1.6), (reply, 0.38, 5.4)), 1.1, 5.0, 1400), -14


def base_alarm():
    """The base's own horn, heard across the yard: a struck gong held like a note, three blasts."""
    blast_ = freeze(["gong_01"], 1.1, 0.9, 180, 1500)
    horn = 0.16 * blast_ + sum(tone(1.1, f, f * 1.05, 2) * g for f, g in ((233, 0.7), (277, 0.5), (466, 0.22), (699, 0.12)))
    horn = drive(swell(horn, 0.08, 0.25), 2.2)
    return outdoors(mix((horn, 1.0), (horn, 1.0, 1.7), (horn, 1.0, 3.4)), 0.9, 2.4, 1500), -18.5


def lift_off():
    """A small ship leaves the deck of its bay and takes its legs in. Cut to the steps `wheels-up`
    and `lift-off` of the solo mission: 8 s, with a leg home at 4.8, 5.8 and 7.1."""
    n = 9.4
    s = t(n)
    ramp = np.sin(np.pi / 2 * np.clip(s / 1.8, 0, 1)) ** 2 * np.clip((n - s) / 1.9, 0, 1) ** 1.4
    jets = sweep_lp(loop_layer("thrusterFire_001", n, 0.85) * 0.22, 260, 900, 0.6)
    spool = tone(n, 58, 96, 0.8) + 0.3 * tone(n, 174, 288, 0.8)
    clamps = decay(load("metal_05", 0.6), 0.25)
    air = decay(band(noise(1.4), 900, 5200), 0.42, 0.05)
    servo = lambda sec, f: swell(tone(sec, f, f * 1.12, 1.0) + 0.5 * tone(sec, f * 2.01, f * 2.26, 1.0) + 0.5 * band(noise(sec), f * 2, f * 5), 0.25, 0.3)
    home = lambda name, rate: decay(load(name, rate), 0.22)
    return space(mix(
        (drive(mix((jets * ramp, 1.0), (spool * ramp, 0.34)), 1.3), 0.8),
        (clamps, 0.8, 0.05), (air, 0.16, 0.1), (air, 0.07, 1.0),
        (servo(4.3, 210), 0.05, 0.5), (servo(4.6, 187), 0.045, 1.2), (servo(5.2, 236), 0.045, 1.9),
        (home("impactMetal_003", 0.62), 0.5, 4.8), (home("impactMetal_004", 0.58), 0.45, 5.8), (home("impactMetal_003", 0.5), 0.6, 7.1),
    ), 0.4, 1.6, 1500), -17.5


def ice_run_loop():
    """The ice breaking up behind a ship that is running from it."""
    n = 6.0
    roar = periodic_noise(n, 30, 240) * (1 + 0.35 * loop_tone(n, 0.5) + 0.25 * loop_tone(n, 1.17, 0.3))
    grind = periodic_noise(n, 300, 1500) * np.clip(0.4 + 0.6 * loop_tone(n, 2.83) * loop_tone(n, 1.33, 0.2), 0, 1)
    cracks = grains("glass_breaking_04", n, 26, 240, 5200)
    return roar * 0.95 + grind * 0.22 + cracks * 0.30 + (loop_tone(n, 41) + 0.6 * loop_tone(n, 41.5, 0.3)) * 0.6, -17


def rift_loop():
    """Standing under it."""
    n = 10.0
    breath = 1 + 0.35 * loop_tone(n, 0.1) + 0.15 * loop_tone(n, 0.3, 0.4)
    core = loop_tone(n, 33) + 0.7 * loop_tone(n, 33.4, 0.3) + 0.3 * loop_tone(n, 49.6, 0.6)
    return (freeze(["gong_02", "slam_03"], n, 0.2, 26, 380) * 0.8 + core * 0.7) * breath, -21


# --- the film before the Solo mission ----------------------------------------------
# Three shots (see `content/tutorials/solo.json`): the Earth from 0:00, the cities from 0:09.5, the signs from 0:26,
# black at 0:49. The hits below are on its cuts and on the moments the lights fail.
def strings(sec, freq, bright, pan=0.0):
    """A section of players on one note: each a little out of tune, each wandering a little."""
    x, out = t(sec), np.zeros((2, int(sec * SR)))
    for i in range(6):
        drift = 1 + 0.0032 * rng.uniform(-1, 1) + 0.0011 * np.sin(2 * np.pi * rng.uniform(4.6, 5.6) * x + rng.uniform(0, 6)) * np.minimum(1, x / 1.5)
        turn = 2 * np.pi * np.cumsum(freq * drift) / SR
        voice = sum(np.sin(k * turn + rng.uniform(0, 6)) / k / (1 + (k * freq / bright) ** 2) for k in range(1, 1 + int(min(24, 5500 / freq))))
        side = np.clip(pan + (i - 2.5) / 3.2, -1, 1)
        out += np.stack([np.sqrt((1 - side) / 2), np.sqrt((1 + side) / 2)])[:, None] * voice
    return out / 6


def felt(freq, sec=6.0):
    """One soft piano note, felt between hammer and string."""
    parts = [decay(tone(sec, freq * k * (1 + 0.0004 * k * k)), 2.6 / k ** 0.8 * (220 / freq) ** 0.3, 0.006) / k ** 1.7 for k in range(1, 7)]
    return sum(parts) + 0.05 * np.pad(decay(band(noise(0.12), 120, 900), 0.03), (0, int(sec * SR) - int(0.12 * SR)))


def note(n):
    return 440 * 2 ** ((n - 69) / 12)


class Film:
    """The score of a film `end` seconds long: a stereo desk with one hall behind it."""

    def __init__(self, end):
        self.end = end
        self.dry, self.wet = np.zeros((2, int(end * SR))), np.zeros((2, int(end * SR)))

    def put(self, x, at, gain, send=0.6, pan=0.0):
        x = np.atleast_2d(x)
        if len(x) == 1:
            x = np.stack([x[0] * np.sqrt((1 - pan) / 2), x[0] * np.sqrt((1 + pan) / 2)]) * np.sqrt(2)
        i = int(at * SR)
        x = x[:, :self.dry.shape[1] - i] * gain
        self.dry[:, i:i + x.shape[1]] += x
        self.wet[:, i:i + x.shape[1]] += x * send

    def deep(self, at, gain):
        self.put(drive(mix((decay(tone(4.5, 62, 29, 4), 1.3, 0.006), 1.0), (load("boom_4", 0.4, 4.0), 0.5), (load("lowFrequency_explosion_001", 0.45, 3.0), 0.4)), 1.4), at, gain, 0.8)

    def rise(self, at, gain):
        self.put(mix((backwards(load("gong_02", 0.24, 7.0), 0.004), 0.8), (swell(freeze(["spring_05", "gong_01"], 7.0, 0.5, 200, 2600), 6.9, 0.03) * 0.16, 1.0), (swell(tone(7.0, 55, 110, 0.6), 6.8, 0.03), 0.35)), at, gain, 0.25)

    def printed(self, black):
        """With its hall, and cut to silence as the picture goes black."""
        wet = self.wet.mean(axis=0)
        hall = space(wet, 1.0, 5.5, 2600, 0.03)
        hall[:, :len(wet)] -= wet
        return (self.dry + 0.62 * hall[:, :self.dry.shape[1]]) * np.clip((black + 0.6 - t(self.end)) / 0.9, 0, 1) ** 1.5


def opening():
    film = Film(51.0)
    put, deep = film.put, film.deep

    # Under all of it, one low D that never quite holds still.
    pedal = (tone(49, note(26)) + 0.5 * tone(49, note(26) * 1.004) + 0.25 * tone(49, note(38)) + 0.12 * tone(49, note(38) * 1.003))
    put(swell(pedal * (1 + 0.18 * np.sin(2 * np.pi * 0.11 * t(49))), 4.0, 0.5), 0, 0.17, 0.15)
    put(swell(freeze(["gong_02"], 49.0, 0.3, 40, 700), 6.0, 0.6), 0, 0.028, 0.5)

    # The Earth. High and still.
    deep(0.6, 0.42)
    for n, at, sec, gain, pan in ((81, 1.0, 9.5, 0.030, -0.5), (76, 2.4, 8.4, 0.034, 0.5), (69, 3.4, 7.6, 0.05, 0.1), (62, 0.8, 9.8, 0.07, 0.0)):
        put(np.stack([swell(c, 2.6, 2.6) for c in strings(sec, note(n), 1500, pan)]), at, gain, 1.0)
    for n, at in ((74, 1.6), (69, 3.1), (76, 4.6), (74, 7.0)):
        put(felt(note(n)), at, 0.15, 1.0, 0.15)

    # The cities. The one warm place in it, and it opens as it goes.
    deep(9.4, 0.5)
    chords = ((46, 53, 58, 62, 69), (41, 53, 57, 60, 67), (48, 52, 55, 60, 67), (50, 53, 57, 62, 64))
    for i, chord in enumerate(chords):
        at = 9.5 + 4.15 * i
        for j, n in enumerate(chord):
            put(np.stack([swell(c, 1.3, 1.9) for c in strings(5.8, note(n), 1100 + 260 * i, (j - 2) / 4)]), at, (0.17, 0.12, 0.1, 0.085, 0.06)[j] * (1 + 0.12 * i), 0.7)
        put(tone(5.0, note(chord[0] - 12)) * np.sin(np.pi * np.linspace(0, 1, int(5 * SR))) ** 0.5, at, 0.12, 0.1)
    # One note for each world, as its name appears.
    for n, at, pan in ((70, 11.5, -0.3), (72, 13.1, 0.0), (77, 14.7, 0.3), (76, 17.8, 0.1), (74, 19.3, -0.1), (69, 21.9, 0.0)):
        put(felt(note(n)), at, 0.24, 0.9, pan)

    # The signs. The warmth goes; what is left leans a half step the wrong way.
    deep(26.0, 0.55)
    for n, at, sec, gain, pan in ((50, 26.0, 22.6, 0.10, 0), (57, 27.0, 21.6, 0.07, -0.4), (58, 33.0, 15.6, 0.055, 0.4), (63, 41.0, 7.7, 0.05, -0.2), (75, 41.0, 7.7, 0.03, 0.5)):
        put(np.stack([swell(c, 3.5, 0.35) for c in strings(sec, note(n), 900, pan)]), at, gain, 0.7)
    # The call: three notes nobody on Europa played. It comes back lower, slower and nearer.
    for at, pitch, gap, gain in ((27.2, 1.0, 0.42, 0.10), (31.0, 1.0, 0.42, 0.07), (35.0, 0.84, 0.55, 0.14), (39.0, 0.84, 0.55, 0.08), (45.5, 0.63, 0.7, 0.2)):
        for k, step in enumerate((0, 6, 1)):
            f = note(86 + step) * pitch
            sound = np.sin(2 * np.pi * f * t(1.9) + 1.6 * np.exp(-t(1.9) * 5) * np.sin(2 * np.pi * f * 1.41 * t(1.9)))
            put(decay(sound, 0.45, 0.02), at + gap * k, gain * (1, 0.8, 0.9)[k], 1.6, (-0.4, 0.4, 0.0)[k])
    for at, gain in ((35.0, 0.5), (36.1, 0.32), (45.5, 0.6)):
        deep(at, gain)
        put(backwards(load("gong_01", 0.45, 2.6)), at - 2.6, 0.12, 0.6)
    # A heartbeat, closing in.
    beat = decay(tone(0.7, 70, 38, 6), 0.16, 0.006)
    at = 41.0
    while at < 48.2:
        put(beat, at, 0.16 + 0.03 * (at - 41), 0.3)
        put(beat, at + 0.2, 0.10 + 0.02 * (at - 41), 0.3)
        at += 1.25 - 0.075 * (at - 41)
    film.rise(41.7, 0.34)
    return film.printed(49.0), -15.5


def opening_mars():
    """The second film, 38 s: the wide red world, the canyon, and the lights going out in it."""
    film = Film(41.0)
    put, deep = film.put, film.deep

    # Wind over an open fifth, low. It is a place with air in it, this one.
    pedal = tone(38.5, note(28)) + 0.5 * tone(38.5, note(28) * 1.003) + 0.35 * tone(38.5, note(35)) + 0.12 * tone(38.5, note(40) * 1.002)
    put(swell(pedal * (1 + 0.15 * np.sin(2 * np.pi * 0.09 * t(38.5))), 3.0, 0.5), 0, 0.15, 0.15)
    for side, seed in ((-0.7, 0.13), (0.7, 0.19)):
        gust = 0.45 + 0.35 * np.sin(2 * np.pi * seed * t(38.5) + side) + 0.2 * np.sin(2 * np.pi * seed * 2.7 * t(38.5))
        put(swell(band(noise(38.5), 180, 620) * gust, 3.0, 1.0), 0, 0.05, 0.4, side)

    # Mars. Broad and slow: a horn call nobody answers.
    deep(0.5, 0.5)
    for n, at, sec, gain, pan in ((40, 0.8, 10.5, 0.13, 0.0), (47, 1.2, 10.0, 0.10, -0.4), (56, 2.6, 8.4, 0.07, 0.4), (64, 4.4, 6.6, 0.045, 0.0)):
        put(np.stack([swell(c, 2.4, 2.2) for c in strings(sec, note(n), 1100, pan)]), at, gain, 0.9)
    for n, at in ((64, 1.6), (71, 3.2), (69, 4.8), (64, 7.2)):
        put(felt(note(n)), at, 0.18, 1.0, 0.1)

    # Down to the canyon: it opens under the camera, and so does the chord.
    deep(11.2, 0.55)
    for i, chord in enumerate(((36, 48, 55, 64, 71), (43, 50, 59, 62, 67), (38, 50, 57, 62, 66))):
        at = 11.3 + 4.0 * i
        for j, n in enumerate(chord):
            put(np.stack([swell(c, 1.4, 1.8) for c in strings(5.7, note(n), 1200 + 250 * i, (j - 2) / 4)]), at, (0.17, 0.12, 0.09, 0.08, 0.055)[j] * (1 + 0.15 * i), 0.75)
        put(tone(5.0, note(chord[0] - 12 if chord[0] > 36 else chord[0])) * np.sin(np.pi * np.linspace(0, 1, int(5 * SR))) ** 0.5, at, 0.12, 0.1)
    for n, at, pan in ((71, 13.0, -0.3), (74, 14.6, 0.3), (67, 17.2, 0.0), (66, 20.4, 0.1)):
        put(felt(note(n)), at, 0.2, 0.9, pan)

    # The lights go out, and with each of them a voice of the chord.
    deep(26.0, 0.6)
    for n, at, until, gain, pan in ((40, 26.0, 38.2, 0.13, 0), (47, 26.2, 32.4, 0.09, -0.4), (52, 26.4, 30.6, 0.08, 0.4), (55, 26.6, 28.6, 0.07, 0.0), (41, 32.0, 38.2, 0.09, 0.2), (77, 33.0, 38.2, 0.022, -0.3)):
        put(np.stack([swell(c, 1.2, 0.25) for c in strings(until - at, note(n), 850, pan)]), at, gain, 0.7)
    for at, gain in ((28.0, 0.42), (30.2, 0.48), (32.0, 0.55)):
        deep(at, gain)
        put(decay(band(noise(0.5), 900, 6000), 0.05, 0.002), at, 0.05, 1.4)
    # The call from the first film, nearer than it ever was there.
    for at, pitch, gain in ((29.0, 0.84, 0.10), (34.6, 0.5, 0.22)):
        for k, step in enumerate((0, 6, 1)):
            f = note(86 + step) * pitch
            sound = np.sin(2 * np.pi * f * t(1.9) + 1.6 * np.exp(-t(1.9) * 5) * np.sin(2 * np.pi * f * 1.41 * t(1.9)))
            put(decay(sound, 0.45, 0.02), at + 0.65 * k, gain * (1, 0.8, 0.9)[k], 1.6, (-0.4, 0.4, 0.0)[k])
    film.rise(30.9, 0.34)
    return film.printed(38.0), -15.5


def glass(freq, sec=7.0):
    """A finger on the rim of a glass."""
    s = t(sec)
    x = sum(np.sin(2 * np.pi * freq * k * (1 + 0.0007 * np.sin(2 * np.pi * (3.1 + k) * s)) * s + k) * g for k, g in ((1, 1.0), (2, 0.16), (3.01, 0.07), (5.4, 0.02)))
    return swell(x, 1.3, sec * 0.6)


def opening_europa():
    """The third film, 37 s: the white moon before its planet, the voice under the ice, and the hour it stopped."""
    film = Film(40.0)
    put, deep = film.put, film.deep

    # Cold, wide and very still: two low notes that beat against each other, and glass over them.
    pedal = tone(27.5, note(26)) + 0.5 * tone(27.5, note(26) * 1.0025) + 0.35 * tone(27.5, note(38)) + 0.14 * tone(27.5, note(45) * 1.001)
    put(swell(pedal * (1 + 0.18 * np.sin(2 * np.pi * 0.07 * t(27.5))), 3.0, 1.2), 0, 0.15, 0.2)
    put(swell(band(noise(27.0), 2600, 7000) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.11 * t(27.0))), 4.0, 2.0), 0, 0.010, 0.9, 0.5)

    # The moon, and Jupiter behind it.
    deep(0.6, 0.5)
    for n, at, sec, gain, pan in ((38, 0.8, 12.6, 0.12, 0.0), (45, 1.4, 12.0, 0.09, -0.4), (52, 2.8, 10.6, 0.07, 0.4), (57, 5.0, 8.4, 0.055, -0.2), (66, 7.2, 6.4, 0.04, 0.2)):
        put(np.stack([swell(c, 2.6, 2.4) for c in strings(sec, note(n), 1300, pan)]), at, gain, 0.9)
    for n, at, pan in ((81, 1.2, -0.5), (88, 3.0, 0.5), (86, 5.4, -0.2), (93, 7.6, 0.3), (85, 10.2, 0.0)):
        put(glass(note(n)), at, 0.045, 1.4, pan)
    for n, at in ((69, 2.0), (74, 7.0), (73, 9.2)):
        put(felt(note(n)), at, 0.17, 1.0, 0.1)

    # Down to the ice, and the voice in it: three times, each further away, always the same hour.
    deep(14.1, 0.5)
    for i, chord in enumerate(((38, 50, 57, 62, 69), (34, 50, 58, 62, 65), (36, 48, 55, 64, 67))):
        at = 14.2 + 4.2 * i
        for j, n in enumerate(chord):
            put(np.stack([swell(c, 1.5, 1.9) for c in strings(5.8 if i < 2 else 4.6, note(n), 1000, (j - 2) / 4)]), at, (0.13, 0.10, 0.08, 0.065, 0.045)[j], 0.8)
    for at, gain, pitch, pan in ((19.4, 0.20, 1.0, -0.2), (22.4, 0.13, 0.89, 0.3), (25.0, 0.07, 0.84, 0.0)):
        put(voice([(0, 98 * pitch), (0.7, 147 * pitch), (1.6, 131 * pitch), (2.6, 196 * pitch), (3.4, 98 * pitch)], 3.4, 1300), at, gain, 1.8, pan)
    for n, at, pan in ((74, 16.6, -0.3), (77, 20.8, 0.3), (76, 24.4, 0.0)):
        put(glass(note(n), 5.0), at, 0.04, 1.4, pan)

    # It stops. Nearly nothing, one glass. Then the lights go, one after another, and what did it is in the sky.
    put(glass(note(86), 5.5), 27.3, 0.05, 1.6, 0.0)
    put(felt(note(50)), 28.2, 0.20, 1.1)
    for n, at, gain, pan in ((26, 31.4, 0.17, 0.0), (39, 31.6, 0.11, -0.3), (45, 32.6, 0.09, 0.4), (51, 33.3, 0.08, -0.1), (75, 33.8, 0.022, 0.3)):
        put(np.stack([swell(c, 0.9, 0.3) for c in strings(37.2 - at, note(n), 950, pan)]), at, gain, 0.7)
    for at, gain in ((31.6, 0.45), (32.6, 0.5), (33.3, 0.62)):
        deep(at, gain)
        put(decay(band(noise(0.5), 900, 6000), 0.05, 0.002), at, 0.05, 1.4)
    film.rise(30.2, 0.36)
    return film.printed(37.0), -15.5


SCORES = {opening: SOUNDS / "Opening.mp3", opening_mars: SOUNDS / "OpeningMars.mp3", opening_europa: SOUNDS / "OpeningEuropa.mp3"}

ONE_SHOTS = [laser_fire, kinetic_fire, missile_fire, hit_thud, shield_hit, shield_up, shield_down, tether_fire,
             repair_pulse, boost_engage, boost_disengage, flares, explosion_light, explosion_ship, explosion_heavy,
             explosion_rock, launch_thrust, lock_acquired, lock_lost, fire_blocked, kill_confirm, boundary_warn,
             countdown_tick, countdown_go, hangar_countdown_tick, hangar_countdown_go,
             rift_stir, rift_open, rift_pass, rift_shut, anchor_fall, ring_strike, ice_crack, ice_deep, base_alarm, lift_off]
LOOPS = [engine_hum, engine_thrust, beam_fire, rift_loop, ice_run_loop]
# Takes per sound (each function gets the take index). Keep in step with `takes` in samples.ts.
TAKES = {laser_fire: 4, kinetic_fire: 4, missile_fire: 2, hit_thud: 3, shield_hit: 3,
         explosion_light: 3, explosion_ship: 3, explosion_heavy: 2, explosion_rock: 2}
RECORDED = {*TAKES, tether_fire}


# --- levelling and output -------------------------------------------------------
def loudness(x):
    """Loudest 100 ms, with sub-bass discounted the way small speakers and ears do."""
    x = np.atleast_2d(x)
    y = np.mean([band(c, 70, 9000, 1) ** 2 for c in x], axis=0)
    w = min(len(y), int(0.1 * SR))
    c = np.cumsum(np.concatenate([[0], y]))
    return 10 * np.log10(((c[w:] - c[:-w]) / w).max() + 1e-12)


def tilt(x, cut_db):
    """Trade sub for low-mid: laptops and phones reproduce little under 120 Hz."""
    f = np.fft.rfftfreq(x.shape[-1], 1 / SR)
    shelf = 10 ** (-cut_db / 20 / (1 + (f / 120) ** 4))
    rumble = 1 / np.sqrt(1 + (26 / np.maximum(f, 1e-3)) ** 6)
    return np.fft.irfft(np.fft.rfft(x) * shelf * rumble, x.shape[-1])


def presence(x):
    """Slowing a recording down drags its whole body into the 200-400 Hz box and
    leaves no edge. Thin the box and lift what is left of the attack."""
    f = np.maximum(np.fft.rfftfreq(x.shape[-1], 1 / SR), 1e-3)
    box = -5 * np.exp(-(np.log2(f / 260) / 0.9) ** 2)
    edge = 11 / (1 + (1100 / f) ** 2)
    return np.fft.irfft(np.fft.rfft(x) * 10 ** ((box + edge) / 20), x.shape[-1])


def level(x, target):
    x = x * 10 ** ((target - loudness(x)) / 20)
    peak = np.abs(x).max()
    if peak > 0.84:  # soft ceiling at -1.5 dBFS, leaving the MP3 encoder headroom
        knee = 0.5
        a = np.abs(x)
        x = np.sign(x) * np.where(a < knee, a, knee + (0.84 - knee) * np.tanh((a - knee) / (0.84 - knee)))
    return x


def encode(x, sr, path, args):
    x = np.atleast_2d(x)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", str(len(x)), "-i", "-",
                    "-ar", str(sr), "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
                    *args, str(path)], input=x.T.astype(np.float32).tobytes(), check=True)


def render(job):
    """One sound, seeded by its own name so editing one never changes another."""
    global rng
    name, take = job
    file = name if take is None else f"{name}_{take + 1}"
    rng = np.random.default_rng(zlib.crc32(file.encode()))
    x, target = globals()[name]() if take is None else globals()[name](take)
    if globals()[name] in SCORES:
        encode(level(tilt(x, 2), target), SR, SCORES[globals()[name]], ["-c:a", "libmp3lame", "-b:a", "128k"])
        return
    if globals()[name] in LOOPS:
        x = level(tilt(x, 5), target)
        encode(x, LOOP_SR, OUT / f"{name}.wav", ["-c:a", "pcm_s16le"])
        return
    # Room for the zero-phase filter to ring, or it wraps from the start onto the tail.
    recorded = globals()[name] in RECORDED
    y = tilt(np.pad(x, ((0, 0), (0, SR // 2))), 4 if recorded else 9)
    x = (presence(y) if recorded else y)[:, : x.shape[1]]
    if recorded:  # recordings carry a few ms of lead-in; a trigger pull must not
        peak = np.abs(x).max(axis=0)
        x = x[:, max(0, int(np.argmax(peak > 0.12 * peak.max())) - 90):]
    x = level(x, target)
    # Trim the inaudible end of the tail, then close it.
    loud = np.where(np.abs(x).max(axis=0) > 0.0016)[0]
    x = np.stack([fade(c[: loud[-1] + 1], 0.001, 0.08) for c in x])
    encode(x, SR, OUT / f"{file}.mp3", ["-c:a", "libmp3lame", "-b:a", "128k"])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(max_workers=6) as pool:
        jobs = [(fn.__name__, take) for fn in [*ONE_SHOTS, *LOOPS, *SCORES] for take in (range(TAKES[fn]) if fn in TAKES else [None])]
        list(pool.map(render, [job for job in jobs if job[0] in sys.argv[1:]] if sys.argv[1:] else jobs))


if __name__ == "__main__":
    main()
