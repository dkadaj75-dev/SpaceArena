import { Mesh, Vector3, VertexBuffer, VertexData, type Scene } from "@babylonjs/core";
import { boundaryShieldRenderParams } from "./boundaryProximity.js";

/**
 * UVs for the arena's edge, laid out for the hexagon shader in SceneBuilder.
 *
 * The shader draws `2 * hexDensity` hexagons along one UV unit, the same way on both axes, so they
 * only come out regular where a UV unit is the same distance both ways in the world. It is not in
 * Babylon's own UVs: they run 0..1 over a wall eight times as wide as it is tall, and pinch together
 * at a sphere's poles.
 */

const PHI = (1 + Math.sqrt(5)) / 2;
/** Height of one row of hexagons whose centres are 1 apart. */
const ROW = Math.sqrt(3) / 2;
/** Angle between two neighbouring corners of an icosahedron, seen from its centre. */
const SIDE_ARC = Math.atan(2);
/** Straight pieces per side of a face. Even, so the shell has a vertex where each axis crosses it. */
const PIECES = 24;
/** Enough to hide the folds between faces; many more would shrink the cells around each corner. */
const SMOOTHING_PASSES = 10;

/** A point on a face: how much of each of the face's three corners to add up to get there. */
type Shares = [number, number, number];

/**
 * A sphere made of the 20 triangles of an icosahedron instead of latitude and longitude, so there
 * are no poles: a ship flying straight up meets the same hexagons as one flying sideways.
 *
 * Every triangle shows the same patch of pattern, with a whole number of cells along each side and
 * a cell centred on each corner. That patch mirrors itself across its sides, so any two neighbours
 * join without a seam. (The 12 corners, where only five triangles meet, get a pentagon.)
 */
export function createBoundarySphere(
  name: string,
  radius: number,
  hexDensity: number,
  scene: Scene,
): Mesh {
  // What the shader draws along one UV unit. A face can hold that many cells along each side, so a
  // large sphere has room for five times as many around it.
  const cells = boundaryShieldRenderParams(hexDensity, 0).hexDensity * 2;
  const wanted = Math.round((hexDensity * SIDE_ARC) / Math.PI) || 1;
  const cellsPerSide = Math.min(cells - 1, Math.max(1, wanted));
  const grid = smoothedFace();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (const corners of icosahedronFaces()) {
    grid.forEach((points, row) =>
      points.forEach((shares, column) => {
        const here = positions.length / 3;
        const point = new Vector3();
        corners.forEach((corner, i) => point.addInPlace(corner.scale(shares[i]! * radius)));
        positions.push(point.x, point.y, point.z);
        // Starts at the first cell centre, not at 0: rounding could dip below that and wrap.
        const across = (column + row / 2) / PIECES;
        const up = row / PIECES;
        uvs.push((0.5 + cellsPerSide * across) / cells, (ROW * (1 + cellsPerSide * up)) / cells);

        const above = here + points.length;
        if (column < points.length - 1) indices.push(here, here + 1, above);
        if (column < points.length - 2) indices.push(here + 1, above + 1, above);
      }),
    );
  }

  const data = new VertexData();
  data.positions = positions;
  data.uvs = uvs;
  data.indices = indices;
  const shell = new Mesh(name, scene);
  data.applyToMesh(shell);
  return shell;
}

/** The grid of points on a face, row by row. All 20 faces are alike, so one does for all. */
function smoothedFace(): Shares[][] {
  // Weighted by sine, as a slerp is, so cells keep their size from the middle to the corners.
  const share = (steps: number): number => Math.sin((steps / PIECES) * SIDE_ARC);
  let grid = Array.from({ length: PIECES + 1 }, (_row, row) =>
    Array.from({ length: PIECES + 1 - row }, (_column, column) =>
      onSphere([share(PIECES - column - row), share(column), share(row)]),
    ),
  );

  // Lines would bend sharply where two faces meet. Moving every point to the middle of its six
  // neighbours a few times spreads each bend over several cells.
  for (let pass = 0; pass < SMOOTHING_PASSES; pass++) {
    const before = grid;
    /** The point so many steps towards each corner. */
    const at = (...steps: Shares): Shares => {
      const over = steps.findIndex((count) => count < 0);
      if (over < 0) return before[steps[2]]![steps[1]]!;
      // Over a side is the next face, the mirror image of this one: its far corner is the sum of
      // the two they share, divided by PHI, minus our far corner.
      const twin = at(...(steps.map((count, i) => (i === over ? 1 : count - 1)) as Shares));
      return twin.map((own, i) => (i === over ? -own : own + twin[over]! / PHI)) as Shares;
    };
    grid = before.map((points, c) =>
      points.map((point, b) => {
        const a = PIECES - b - c;
        if (Math.max(a, b, c) === PIECES) return point;
        const around = [
          at(a + 1, b - 1, c),
          at(a - 1, b + 1, c),
          at(a + 1, b, c - 1),
          at(a - 1, b, c + 1),
          at(a, b + 1, c - 1),
          at(a, b - 1, c + 1),
        ];
        return onSphere(
          [0, 1, 2].map((i) => around.reduce((sum, one) => sum + one[i]!, 0)) as Shares,
        );
      }),
    );
  }
  return grid;
}

/** Scale a point to be 1 from the centre. */
function onSphere([a, b, c]: Shares): Shares {
  const length = Math.sqrt(
    a * a + b * b + c * c + 2 * Math.cos(SIDE_ARC) * (a * b + b * c + c * a),
  );
  return [a / length, b / length, c / length];
}

/** The 20 faces of an icosahedron, as their corners, each wound so that its front faces the centre. */
function icosahedronFaces(): Array<[Vector3, Vector3, Vector3]> {
  const corners: Vector3[] = [];
  for (const one of [-1, 1]) {
    for (const phi of [-PHI, PHI]) {
      corners.push(new Vector3(0, one, phi), new Vector3(one, phi, 0), new Vector3(phi, 0, one));
    }
  }
  for (const corner of corners) corner.normalize();

  const faces: Array<[Vector3, Vector3, Vector3]> = [];
  // Neighbours are the only corners less than a right angle apart.
  const near = (a: number, b: number): boolean => a < b && corners[a]!.dot(corners[b]!) > 0;
  corners.forEach((first, a) =>
    corners.forEach((second, b) =>
      corners.forEach((third, c) => {
        if (!near(a, b) || !near(b, c) || !near(a, c)) return;
        faces.push(
          first.cross(second).dot(third) > 0 ? [first, second, third] : [first, third, second],
        );
      }),
    ),
  );
  return faces;
}

/** Make one UV unit cover `unit` world units along both sides of a `width` by `height` face. */
export function proportionUvs(mesh: Mesh, width: number, height: number, unit: number): void {
  const uvs = mesh.getVerticesData(VertexBuffer.UVKind) ?? [];
  mesh.setVerticesData(
    VertexBuffer.UVKind,
    Array.from(uvs, (value, i) => (value * (i % 2 === 0 ? width : height)) / unit),
  );
}
