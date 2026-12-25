import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine, Scene, Vector2, Vector3, VertexBuffer } from "@babylonjs/core";
import { createBoundarySphere } from "./boundaryShell.js";
import { BOUNDARY_FRAGMENT } from "./SceneBuilder.js";

type Vec2 = { x: number; y: number };

const fract = (value: number): number => value - Math.floor(value);
/** The GLSL functions the shader calls. */
const GLSL = {
  vec2: (x: number, y: number): Vec2 => ({ x, y }),
  // Only alpha matters here.
  vec4: (_color: unknown, alpha: number): number => alpha,
  dot: (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y,
  length: (v: Vec2): number => Math.hypot(v.x, v.y),
  fract: (v: Vec2 | number): Vec2 | number =>
    typeof v === "number" ? fract(v) : { x: fract(v.x), y: fract(v.y) },
  mod: (a: number, b: number): number => a - b * Math.floor(a / b),
  clamp: (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value)),
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
};

/** The fragment shader, runnable: without its types, the GLSL it is written in is JavaScript too. */
const shade = new Function(
  ...Object.keys(GLSL),
  ...["vUV", "dFdx", "dFdy", "hexDensity", "hexLineWidth", "opacity", "shieldColor"],
  `let gl_FragColor;
  ${BOUNDARY_FRAGMENT.replace(/^(#extension|precision|varying|uniform) .*$/gm, "")
    .replace(
      /^(?:void|float) (\w+)\((.*)\) \{$/gm,
      (_line, name: string, params: string) =>
        `function ${name}(${params.replace(/\b(void|float|vec2)\b/g, "")}) {`,
    )
    .replace(/\b(float|vec2) (?=\w+ =)/g, "let ")}
  main();
  return gl_FragColor;`,
) as (...args: unknown[]) => number;

/**
 * How strongly the edge is drawn at a UV. One pixel covers `pixel` cells, but `slant` times as many
 * in the direction `toward`, as it does where the edge is seen at a slant.
 */
function drawn(
  uv: Vec2,
  { density = 128, lineWidth = 0.012, opacity = 1, pixel = 0.01, slant = 1, toward = 0 } = {},
): number {
  const step = pixel / (2 * density);
  const [cos, sin] = [step * Math.cos(toward), step * Math.sin(toward)];
  const dFdx = (): Vec2 => ({ x: slant * cos, y: slant * sin });
  const dFdy = (): Vec2 => ({ x: -sin, y: cos });
  return shade(...Object.values(GLSL), uv, dFdx, dFdy, density, lineWidth, opacity, 0);
}

/** The same at a point given in cells. */
function drawnAt(x: number, y: number, options: Parameters<typeof drawn>[1] = {}): number {
  return drawn({ x: x / 256, y: y / 256 }, options);
}

const TWO_ROWS = Math.sqrt(3);

/**
 * How far a point is from the outline of its hexagon, by definition: a hexagon is every point
 * nearer to its centre than to any other centre.
 */
function toOutline(x: number, y: number): number {
  const centres: Vec2[] = [];
  for (let i = -1; i <= 2; i++) {
    for (let j = -1; j <= 2; j++) {
      const corner = { x: Math.floor(x) + i, y: (Math.floor(y / TWO_ROWS) + j) * TWO_ROWS };
      centres.push(corner, { x: corner.x + 0.5, y: corner.y + TWO_ROWS / 2 });
    }
  }
  const from = (c: Vec2): number => Math.hypot(c.x - x, c.y - y);
  const own = centres.reduce((nearest, c) => (from(c) < from(nearest) ? c : nearest));
  return Math.min(
    ...centres
      .filter((c) => c !== own)
      .map((c) => (from(c) ** 2 - from(own) ** 2) / (2 * Math.hypot(c.x - own.x, c.y - own.y))),
  );
}

describe("boundary hexagon pattern", () => {
  /** The broken pattern filled the corners between hexagons: 15% of the edge was solid colour. */
  it("draws the outline of regular hexagons and leaves everything else clear", () => {
    const wrong: string[] = [];
    let ink = 0;
    const steps = 100;
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps; j++) {
        const x = (2 * (i + 0.37)) / steps;
        const y = (2 * TWO_ROWS * (j + 0.61)) / steps;
        const strength = drawnAt(x, y);
        ink += strength / steps ** 2;
        // The line is 0.012 of a cell wide, with a pixel of 0.01 to fade out in.
        const gap = toOutline(x, y);
        if (gap > 0.012 ? strength > 0 : gap < 0.001 && strength < 1)
          wrong.push(`${x}, ${y}: ${strength}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(ink).toBeLessThan(0.05);
  });

  it("draws all six sides of a hexagon, from corner to corner", () => {
    for (let side = 0; side < 6; side++) {
      const angle = (side * Math.PI) / 3;
      for (const along of [-0.28, -0.1, 0, 0.1, 0.28]) {
        const x = 3 + 0.5 * Math.cos(angle) - along * Math.sin(angle);
        const y = 2 * TWO_ROWS + 0.5 * Math.sin(angle) + along * Math.cos(angle);
        expect(drawnAt(x, y), `side ${side}, ${along} from its middle`).toBeCloseTo(1, 5);
      }
    }
  });

  it("keeps lines thin up close, and fades them instead of breaking them up far away", () => {
    for (const cellPixels of [3000, 300, 100, 30, 8]) {
      const pixel = 1 / cellPixels;
      // Straight across the side between two neighbours, a quarter of a pixel at a time.
      const across = Array.from({ length: 33 }, (_, i) =>
        drawnAt(3.5 + ((i - 16) / 4) * pixel, 2 * TWO_ROWS, { pixel }),
      );
      const width = across.reduce((sum, strength) => sum + strength / 4, 0);
      expect(width, `${cellPixels} pixels per cell`).toBeCloseTo(
        Math.min(0.012 * cellPixels, 2.5),
        5,
      );
      for (let i = 1; i < across.length; i++) {
        // Never from clear to solid within a pixel, which is what looks jagged.
        expect(Math.abs(across[i]! - across[i - 1]!)).toBeLessThanOrEqual(0.2501);
      }
    }
  });

  it.each([
    ["beside a side", { away: 0.49, around: 0.2, toward: 0.5 }],
    [
      "in a corner, where the line that shows is not the nearest one",
      { away: 0.547, around: 0.5, toward: 1.6 },
    ],
  ])("draws all sides alike at a slant, %s", (_where, { away, around, toward }) => {
    // The same view of the same point, turned to each of the six sides and mirrored, in a hexagon
    // of each of the two grids.
    const strengths = [0, 0.5].flatMap((shift) =>
      [1, -1].flatMap((mirror) =>
        [0, 1, 2, 3, 4, 5].map((turn) => {
          const turned = (angle: number): number => mirror * angle + (turn * Math.PI) / 3;
          const x = 3 + shift + away * Math.cos(turned(around));
          const y = (2 + shift) * TWO_ROWS + away * Math.sin(turned(around));
          return drawnAt(x, y, { slant: 8, toward: turned(toward) });
        }),
      ),
    );
    expect(strengths[0]).toBeGreaterThan(0.01);
    for (const strength of strengths) expect(strength).toBeCloseTo(strengths[0]!, 6);
  });

  it("never draws stronger than the opacity it is given", () => {
    expect(drawnAt(3.5, 2 * TWO_ROWS, { opacity: 0.42 })).toBeCloseTo(0.42, 5);
  });
});

describe("boundary sphere", () => {
  const RADIUS = 126;
  let engine: NullEngine;
  let scene: Scene;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });

  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  /** Both ends of every side of every triangle. */
  function sides(density: number) {
    const shell = createBoundarySphere("shell", RADIUS, density, scene);
    const positions = shell.getVerticesData(VertexBuffer.PositionKind)!;
    const uvs = shell.getVerticesData(VertexBuffer.UVKind)!;
    const ends = Array.from(shell.getIndices()!, (i) => ({
      at: Vector3.FromArray(positions, i * 3),
      uv: Vector2.FromArray(uvs, i * 2),
    }));
    return ends.map((from, i) => ({ from, to: ends[i % 3 === 2 ? i - 2 : i + 1]! }));
  }

  // A density past 128 is more than the shader draws along one UV unit, but not more than fits.
  it.each([720, 128, 30.5, 1])("joins its faces without a seam at density %s", (density) => {
    const seen = new Map<string, number[]>();
    for (const { from, to } of sides(density)) {
      for (const t of [0.25, 0.5, 0.75]) {
        const place = Vector3.Lerp(from.at, to.at, t)
          .asArray()
          .map((n) => Math.round(n * 1000));
        const strengths = seen.get(place.join()) ?? [];
        seen.set(place.join(), strengths);
        strengths.push(
          drawn(Vector2.Lerp(from.uv, to.uv, t), {
            density: Math.min(density, 128),
            lineWidth: 0.08,
            pixel: 0.08,
          }),
        );
      }
    }
    // Every side belongs to two triangles, so there is no gap to look out through.
    const pairs = [...seen.values()];
    expect(pairs.filter((strengths) => strengths.length !== 2)).toEqual([]);
    expect(pairs.filter(([a, b]) => Math.abs(a! - b!) > 0.01)).toEqual([]);
  });

  it.each([720, 128])(
    "has regular hexagons everywhere, poles included, at density %s",
    (density) => {
      const usual = (2 * Math.PI * RADIUS) / (2 * density);
      const sizes = sides(density).map(
        ({ from, to }) =>
          Vector3.Distance(from.at, to.at) / (256 * Vector2.Distance(from.uv, to.uv)) / usual,
      );
      expect(sizes.reduce((a, b) => Math.min(a, b))).toBeGreaterThan(0.65);
      expect(sizes.reduce((a, b) => Math.max(a, b))).toBeLessThan(1.25);
    },
  );
});
