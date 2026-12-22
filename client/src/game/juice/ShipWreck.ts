import { Color4, MultiMaterial, Quaternion, Vector3, type InstancedMesh, type Material, type Mesh } from "@babylonjs/core";
import type { RenderRecipe } from "@space-arena/shared";
import type { AssetRegistry } from "../../core/AssetRegistry.js";

/** One hull component, ready to be instanced into any number of wrecks. */
export interface WreckPart {
  readonly master: Mesh;
  /** Centre of the part on the intact ship, ship space. */
  readonly home: Vector3;
  /** Exploded-view displacement, ship space. */
  readonly offset: Vector3;
  readonly radius: number;
}

/** The instance-side tint; plain `color` is taken by the parts' own vertex colours. */
const TINT = "instanceColor";

/** A paint clone's slot keeps the source name as a prefix (`HULL_SKIN.cosmetic…`). */
function materialNamed(hull: Mesh, name: string): Material | null {
  const material = hull.material;
  const slots = material instanceof MultiMaterial ? material.subMaterials : [material];
  return slots.find((slot) => slot && (slot.name === name || slot.name.startsWith(`${name}.`))) ?? null;
}

/**
 * Debris masters, one set per hull master, so a wreck wears the exact livery
 * the ship died in and every wreck of the same hull shares its draw calls.
 */
export class ShipWreckBank {
  private readonly sets = new Map<number, WreckPart[]>();

  constructor(private readonly assets: AssetRegistry) {}

  /** Parts for this hull, or null when it has none loaded (caller falls back to shards). */
  partsFor(hull: Mesh, render: RenderRecipe): readonly WreckPart[] | null {
    if (hull.isDisposed()) return null;
    const cached = this.sets.get(hull.uniqueId);
    if (cached) return cached;
    const sources = this.assets.breakupParts(render);
    if (!sources) return null;
    const parts: WreckPart[] = [];
    for (const source of sources) {
      const material = materialNamed(hull, source.materialName);
      if (!material) continue;
      const master = source.mesh.clone(`wreck.${hull.name}.${source.name}`, null, true);
      master.material = material;
      master.isPickable = false;
      // Per-instance tint: flash-lit at first, then scorched.
      master.registerInstancedBuffer(TINT, 4);
      master.instancedBuffers[TINT] = new Color4(1, 1, 1, 1);
      master.setEnabled(false);
      parts.push({ master, home: source.home, offset: source.offset, radius: source.radius });
      // Compile now: the first kill of a match must not stall on a shader. The
      // tint is only compiled in for a mesh that HAS instances, hence the spare.
      const spare = master.createInstance(`${master.name}.spare`);
      spare.setEnabled(false);
      material.forceCompilation(master, undefined, { useInstances: true });
    }
    if (parts.length === 0) return null;
    // Largest first: a tier that draws fewer parts keeps the ones that matter.
    parts.sort((a, b) => b.radius - a.radius);
    this.sets.set(hull.uniqueId, parts);
    return parts;
  }

  dispose(): void {
    for (const parts of this.sets.values()) for (const part of parts) part.master.dispose(false, false);
    this.sets.clear();
  }
}

interface Piece {
  readonly mesh: InstancedMesh;
  readonly tint: Color4;
  /** All in world axes relative to the wreck's drifting centre. */
  readonly home: Vector3;
  readonly throwOut: Vector3;
  readonly drift: Vector3;
  readonly spinAxis: Vector3;
  readonly spinRate: number;
  readonly rotation: Quaternion;
}

const spin = new Quaternion();

/**
 * How far along its exploded-view displacement a part is, `t` seconds after the
 * hull lets go: 0 at the instant of death (the ship is still whole), a hard
 * shove, then an endless slow drift. Pure so the curve is testable.
 */
export function wreckSpread(t: number): number {
  return t <= 0 ? 0 : 1.9 * (1 - Math.exp(-2.6 * t)) + 0.45 * t;
}

/** One ship coming apart, posed as a closed form of its age. */
export class ShipWreck {
  private readonly pieces: Piece[] = [];

  constructor(parts: readonly WreckPart[], attitude: Quaternion, parent: Mesh["parent"], random: () => number = Math.random) {
    const signed = (): number => random() * 2 - 1;
    for (const part of parts) {
      const mesh = part.master.createInstance(`${part.master.name}.piece`);
      mesh.isPickable = false;
      mesh.parent = parent;
      mesh.rotationQuaternion = attitude.clone();
      const tint = new Color4(1, 1, 1, 1);
      mesh.instancedBuffers[TINT] = tint;
      const home = part.home.applyRotationQuaternion(attitude);
      const throwOut = part.offset.applyRotationQuaternion(attitude).scale(0.8 + random() * 0.5);
      // Small pieces are thrown harder and tumble faster than hull plates.
      const lightness = 1 / Math.max(0.35, part.radius);
      const drift = new Vector3(signed(), signed(), signed()).scaleInPlace(0.35 + 0.3 * lightness);
      const spinAxis = new Vector3(signed(), signed(), signed());
      if (spinAxis.lengthSquared() < 1e-4) spinAxis.y = 1;
      spinAxis.normalize();
      this.pieces.push({
        mesh, tint, home, throwOut, drift, spinAxis,
        spinRate: (0.5 + random() * 0.9) * Math.min(3, lightness),
        rotation: attitude.clone(),
      });
    }
    this.pose(0, 1);
  }

  get count(): number {
    return this.pieces.length;
  }

  /** `presence` 1 → 0 shrinks the wreck away at the end of its life. */
  pose(seconds: number, presence: number): void {
    const t = Math.max(0, seconds);
    const spread = wreckSpread(t);
    // Tumble builds up from rest, so the break starts from the exact ship pose.
    const turned = t - (1 - Math.exp(-3 * t)) / 3;
    const lit = Math.exp(-t * 5);
    const char = 0.3 + 0.7 * Math.exp(-t * 1.6);
    for (const piece of this.pieces) {
      const m = piece.mesh;
      m.position.set(
        piece.home.x + piece.throwOut.x * spread + piece.drift.x * t,
        piece.home.y + piece.throwOut.y * spread + piece.drift.y * t,
        piece.home.z + piece.throwOut.z * spread + piece.drift.z * t,
      );
      Quaternion.RotationAxisToRef(piece.spinAxis, piece.spinRate * turned, spin);
      spin.multiplyToRef(piece.rotation, m.rotationQuaternion!);
      m.scaling.setAll(Math.max(0.001, presence));
      piece.tint.set(char + lit * 1.4, char + lit * 0.75, char + lit * 0.3, 1);
    }
  }

  /** Where a random piece is now, relative to the wreck's centre. */
  samplePosition(random: number, out: Vector3): void {
    const piece = this.pieces[Math.min(this.pieces.length - 1, Math.floor(random * this.pieces.length))];
    if (piece) out.copyFrom(piece.mesh.position);
    else out.setAll(0);
  }

  /** Live positions of the `count` pieces thrown hardest. */
  fastestPositions(count: number): Vector3[] {
    return [...this.pieces]
      .sort((a, b) => b.throwOut.lengthSquared() - a.throwOut.lengthSquared())
      .slice(0, count)
      .map((piece) => piece.mesh.position);
  }

  dispose(): void {
    for (const piece of this.pieces) piece.mesh.dispose();
    this.pieces.length = 0;
  }
}
