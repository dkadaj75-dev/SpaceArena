import { describe, expect, it } from "vitest";
import { frameShip, hangarSplit, type CoveredEdges, type SeenPoint } from "./hangarLayout.js";

const SCREENS = [[390, 844], [844, 390], [832, 384], [1280, 720], [1920, 1080], [2560, 1080]] as const;

describe("hangarSplit", () => {
  it("puts the ship on the left of a wide screen and on top of a tall one", () => {
    const wide = hangarSplit(1280, 720);
    expect(wide.landscape).toBe(true);
    expect(wide.stage).toMatchObject({ x: 0, y: 0, height: 1 });
    // Babylon measures a viewport from the BOTTOM, so the top part starts at the panel's height.
    const tall = hangarSplit(390, 844);
    expect(tall.landscape).toBe(false);
    expect(tall.stage).toMatchObject({ x: 0, width: 1 });
    expect(tall.stage.y).toBeCloseTo(tall.panelPx / 844, 9);
    expect(tall.stage.y + tall.stage.height).toBeCloseTo(1, 9);
  });

  it("leaves no gap and no overlap between the ship's window and the panel", () => {
    for (const [w, h] of SCREENS) {
      const { landscape, panelPx, stage } = hangarSplit(w, h);
      const window = landscape ? stage.width * w : stage.height * h;
      expect(window + panelPx).toBeCloseTo(landscape ? w : h, 6);
    }
  });

  it("gives the ship the larger part of every wide screen", () => {
    for (const [w, h] of SCREENS) {
      const split = hangarSplit(w, h);
      if (split.landscape) expect(split.stage.width).toBeGreaterThan(0.6);
      else expect(split.stage.height).toBeGreaterThan(0.4);
    }
  });

  it("treats a square screen as a tall one, and survives an absurd one", () => {
    expect(hangarSplit(500, 500).landscape).toBe(false);
    expect(hangarSplit(0, 0).stage.height).toBeGreaterThan(0);
    expect(hangarSplit(200, 100).stage.width).toBeGreaterThan(0.3);
  });
});

describe("frameShip", () => {
  const FOV = 0.8;
  const OPEN: CoveredEdges = { top: 0, bottom: 0, sides: 0 };
  const READOUT: CoveredEdges = { top: 0.1, bottom: 0.25, sides: 0.05 };

  const box = (right: number, up: number, ahead: number): SeenPoint[] =>
    [-1, 1].flatMap((a) => [-1, 1].flatMap((b) => [-1, 1].map((c) => ({ right: a * right, up: b * up, ahead: c * ahead }))));

  /** Where the corners land in the window, 0..1 from its top left, for the camera the frame describes. */
  function drawn(corners: readonly SeenPoint[], aspect: number, frame: ReturnType<typeof frameShip>) {
    const half = Math.tan(FOV / 2);
    const x = corners.map((c) => 0.5 + (c.right - frame.right) / ((frame.radius + c.ahead) * half * aspect) / 2);
    const y = corners.map((c) => 0.5 - (c.up - frame.up) / ((frame.radius + c.ahead) * half) / 2);
    return { left: Math.min(...x), right: Math.max(...x), top: Math.min(...y), bottom: Math.max(...y) };
  }

  it("keeps every corner clear of what is drawn over the edges, and fills the rest", () => {
    // A long thin ship, a wide flat one and a squarish one, in the three shapes of window there are.
    for (const corners of [box(1, 0.6, 4), box(3, 0.5, 1.5), box(2, 1, 2)]) {
      for (const aspect of [0.8, 1.11, 1.33]) {
        const at = drawn(corners, aspect, frameShip(corners, FOV, aspect, READOUT, 0));
        expect(at.top).toBeGreaterThan(0.1 - 0.01);
        expect(at.bottom).toBeLessThan(0.75 + 0.01);
        expect(at.left).toBeGreaterThan(0.05 - 0.01);
        expect(at.right).toBeLessThan(0.95 + 0.01);
        expect(Math.max((at.right - at.left) / 0.9, (at.bottom - at.top) / 0.65)).toBeGreaterThan(0.95);
      }
    }
  });

  it("looks at the middle when nothing covers the window", () => {
    const { right, up } = frameShip(box(2, 1, 2), FOV, 1, OPEN, 0);
    expect(right).toBeCloseTo(0, 6);
    expect(up).toBeCloseTo(0, 6);
  });

  it("puts a ship seen at an angle in the middle of the free part, with room to spare", () => {
    // Nose near and to the right, tail far and to the left: the way the hangar shows one.
    const corners = box(1, 0.5, 3).map((c) => ({ right: c.right - c.ahead * 0.5, up: c.up + c.ahead * 0.3, ahead: c.ahead }));
    const at = drawn(corners, 1.11, frameShip(corners, FOV, 1.11, READOUT, 20));
    expect((at.left + at.right) / 2).toBeCloseTo(0.5, 3);
    expect((at.top + at.bottom) / 2).toBeCloseTo((0.1 + 0.75) / 2, 3);
  });

  it("stays back when told to, and never goes inside the box", () => {
    expect(frameShip(box(1, 1, 1), FOV, 1, OPEN, 50).radius).toBe(50);
    expect(frameShip(box(0.01, 0.01, 5), FOV, 1, OPEN, 0).radius).toBeGreaterThan(5);
    expect(frameShip(box(0, 0, 0), FOV, 0, OPEN, 0).radius).toBeGreaterThan(0);
  });
});
