import { Constants, RawTexture, type Scene, type Texture } from "@babylonjs/core";

/**
 * Procedural sprites for smoke and fire. A round gradient reads as a glowing
 * dot however many of them overlap; gas needs broken, cloudy edges. Generated
 * once per scene and shared, exactly like {@link getParticleTexture}: whoever
 * uses one must dispose its particle system with `dispose(false)`.
 */
const CELL = 64;
/** The sheet is 2x2 cells: four different puffs. */
const SHEET_CELLS = 2;
export const SMOKE_SPRITE = { cell: CELL, count: SHEET_CELLS * SHEET_CELLS } as const;

const puffs = new WeakMap<Scene, Texture>();
const wisps = new WeakMap<Scene, Texture>();
const glows = new WeakMap<Scene, Texture>();
const rings = new WeakMap<Scene, Texture>();

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, seed);
  const b = hash(ix + 1, iy, seed);
  const c = hash(ix, iy + 1, seed);
  const d = hash(ix + 1, iy + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number, seed: number): number {
  return noise(x, y, seed) * 0.52 + noise(x * 2.1, y * 2.1, seed + 1) * 0.28 + noise(x * 4.3, y * 4.3, seed + 2) * 0.2;
}

function cachedTexture(
  cache: WeakMap<Scene, Texture>,
  scene: Scene,
  size: number,
  texel: (x: number, y: number) => readonly [shade: number, alpha: number],
): Texture {
  const cached = cache.get(scene);
  if (cached) return cached;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [shade, alpha] = texel(x, y);
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = Math.round(255 * Math.min(1, Math.max(0, shade)));
      data[i + 3] = Math.round(255 * Math.min(1, Math.max(0, alpha)));
    }
  }
  const texture = RawTexture.CreateRGBATexture(data, size, size, scene, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
  texture.hasAlpha = true;
  texture.wrapU = texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  cache.set(scene, texture);
  return texture;
}

/** Four cloudy puffs in a 2x2 sheet, lightly shaded so they read as volumes. */
export function getSmokeTexture(scene: Scene): Texture {
  return cachedTexture(puffs, scene, CELL * SHEET_CELLS, (px, py) => {
    const seed = 11 + (px >= CELL ? 7 : 0) + (py >= CELL ? 23 : 0);
    const x = ((px % CELL) + 0.5) / CELL * 2 - 1;
    const y = ((py % CELL) + 0.5) / CELL * 2 - 1;
    const n = fbm(x * 2.2 + 9, y * 2.2 + 9, seed);
    const r = Math.hypot(x, y);
    // Noise pushes the rim in and out; the hard zero at the cell edge keeps
    // neighbouring cells from bleeding into each other through the mips.
    const body = Math.max(0, 1 - (r + (0.5 - n) * 0.9) / 0.82);
    const rim = Math.min(1, Math.max(0, (0.96 - r) / 0.2));
    const light = fbm(x * 2.2 + 8.8, y * 2.2 + 9.2, seed) - n;
    return [0.78 + light * 2.2, Math.min(1, body * 1.7) * rim * (0.55 + 0.45 * n)];
  });
}

/**
 * Four soft wisps in the same 2x2 layout, for ship trails: with no edge of their
 * own, overlapping wisps melt into one continuous streak where puffs would
 * still be countable.
 */
export function getWispTexture(scene: Scene): Texture {
  return cachedTexture(wisps, scene, CELL * SHEET_CELLS, (px, py) => {
    const seed = 41 + (px >= CELL ? 7 : 0) + (py >= CELL ? 23 : 0);
    const x = ((px % CELL) + 0.5) / CELL * 2 - 1;
    const y = ((py % CELL) + 0.5) / CELL * 2 - 1;
    const r = Math.hypot(x, y);
    const n = fbm(x * 1.8 + 9, y * 1.8 + 9, seed);
    // Flat-topped on purpose: a peaked centre shows up as a dot in the streak.
    const falloff = Math.max(0, 1 - (r / 0.96) ** 2);
    return [0.86 + (n - 0.5) * 0.3, falloff * falloff * (0.55 + 0.9 * n)];
  });
}

/** Soft flash: a small hot centre with a long falloff, so it has no visible edge. */
export function getFlashTexture(scene: Scene): Texture {
  return cachedTexture(glows, scene, 64, (px, py) => {
    const r = Math.hypot((px + 0.5) / 32 - 1, (py + 0.5) / 32 - 1);
    const falloff = Math.max(0, 1 - r);
    return [1, falloff * falloff * (0.35 + 0.65 * Math.exp(-r * r * 9))];
  });
}

/** Thin, uneven pressure ring. */
export function getShockRingTexture(scene: Scene): Texture {
  return cachedTexture(rings, scene, 128, (px, py) => {
    const x = (px + 0.5) / 64 - 1;
    const y = (py + 0.5) / 64 - 1;
    const r = Math.hypot(x, y);
    const n = fbm(x * 3 + 5, y * 3 + 5, 91);
    const front = Math.exp(-(((r - 0.9) / 0.022) ** 2));
    const wake = r < 0.9 ? Math.max(0, (r - 0.5) / 0.4) ** 3 * 0.3 : 0;
    return [1, (front + wake) * (0.35 + 0.9 * n) * (r < 0.98 ? 1 : 0)];
  });
}
