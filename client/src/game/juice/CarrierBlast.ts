import { Color3, Color4, Constants, Mesh, MeshBuilder, ParticleSystem, PBRMaterial, Quaternion, StandardMaterial, TransformNode, Vector3, VertexBuffer, VertexData, type AbstractMesh, type Scene, type Texture } from "@babylonjs/core";
import { getParticleTexture } from "../particleTexture.js";
import { getFlashTexture, getShockRingTexture, getSmokeTexture, SMOKE_SPRITE } from "../smokeTexture.js";
import type { ParticleQuality } from "./ExplosionFx.js";

/** Where the hull parts, along its length, and how far the tear wanders from there. */
const CUTS = [-31, 1, 33] as const;
const RAGGED = 4.5;
/** Fires before the end, one about every this many seconds, sooner and sooner. */
const FIRE_GAP_SEC = 0.24;
/** Blasts among the pieces afterwards. */
const AFTER_GAP_SEC = 0.42;
/** Where fire can break out: the hull's own extent, in carrier space. */
const HULL = { bow: 58, stern: -52, low: -7, high: 15, flank: 17 };

interface Piece {
  readonly node: TransformNode;
  readonly velocity: Vector3;
  readonly axis: Vector3;
  readonly rate: number;
  readonly embers: readonly Mesh[];
}

interface Glow {
  readonly mesh: Mesh;
  readonly material: StandardMaterial;
  age: number;
  life: number;
  size: number;
  grow: number;
}

/** Which piece of the hull a point at (x, y, z) goes with. */
export function pieceAt(x: number, y: number, z: number): number {
  const tear = (Math.sin(y * 0.9 + 1) + Math.sin(z * 0.7) + Math.sin((y + z) * 2.3) * 0.5) * (RAGGED / 2.5);
  let piece = 0;
  for (const cut of CUTS) if (x + tear > cut) piece++;
  return piece;
}

/**
 * The end of a carrier: fires break out along the hull, then it goes, in four
 * pieces that tumble apart with their torn ends alight. Everything hangs off the
 * carrier's own node, in its space.
 */
export class CarrierBlast {
  /** The ship as it was. */
  private readonly hull: readonly AbstractMesh[];
  private readonly pieces: Piece[] = [];
  private readonly made: { dispose(): void }[] = [];
  private readonly glows: Glow[] = [];
  private readonly fire: ParticleSystem | null;
  private readonly smoke: ParticleSystem | null;
  private readonly sparks: ParticleSystem | null;
  private readonly spot = new Vector3();
  private readonly step = new Quaternion();
  private sec = 0;
  private next = 0.1;
  private gone = false;

  constructor(
    private readonly scene: Scene,
    private readonly node: TransformNode,
    private readonly blastSec: number,
    particles: ParticleQuality,
    /** A blast at this point of the arena; `size` 1 is the ship itself going. */
    private readonly onBlast: (at: Vector3, size: number) => void,
  ) {
    this.hull = node.getChildMeshes().filter((mesh) => mesh.isEnabled() && mesh.getTotalVertices() > 0);
    this.tear();
    const share = particles.enabled ? Math.max(0.5, Math.min(1, particles.budgetMultiplier)) : 0;
    const emitter = new Mesh("fx.carrier.emitter", scene);
    emitter.parent = node;
    emitter.isVisible = false;
    this.made.push(emitter);
    this.smoke = share ? this.cloud("smoke", Math.round(110 * share), emitter) : null;
    this.fire = share ? this.cloud("fire", Math.round(260 * share), emitter) : null;
    this.sparks = share ? this.system("sparks", Math.round(260 * share), emitter, getParticleTexture(scene)) : null;
    if (this.smoke) {
      this.smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
      this.smoke.addColorGradient(0, new Color4(0.7, 0.36, 0.16, 0));
      this.smoke.addColorGradient(0.12, new Color4(0.42, 0.27, 0.19, 0.6), new Color4(0.28, 0.2, 0.16, 0.5));
      this.smoke.addColorGradient(1, new Color4(0.12, 0.12, 0.13, 0));
    }
    if (this.fire) {
      this.fire.addColorGradient(0, new Color4(1, 0.95, 0.78, 0.9));
      this.fire.addColorGradient(0.2, new Color4(1, 0.72, 0.3, 0.75));
      this.fire.addColorGradient(0.55, new Color4(1, 0.32, 0.08, 0.45));
      this.fire.addColorGradient(1, new Color4(0.25, 0.05, 0.02, 0));
      for (const [at, drag] of [[0, 0], [0.4, 0.8], [1, 0.95]] as const) this.fire.addDragGradient(at, drag);
    }
    if (this.sparks) {
      this.sparks.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
      this.sparks.color1 = new Color4(1, 0.8, 0.35, 1);
      this.sparks.color2 = new Color4(1, 0.35, 0.08, 1);
      this.sparks.colorDead = new Color4(0.3, 0.08, 0.02, 0);
    }
    // Running from now on, empty: their shaders are ready by the first fire.
    for (const system of [this.fire, this.smoke, this.sparks]) system?.start();
    for (let i = 0; i < 6; i++) this.glows.push(this.glow(`flash.${i}`, getFlashTexture(scene), true));
    this.glows.push(this.glow("ring", getShockRingTexture(scene), false));
  }

  update(dtMs: number): void {
    const dt = Math.min(100, Math.max(0, dtMs)) / 1000;
    this.sec += dt;
    if (!this.gone && this.sec >= this.blastSec) this.go();
    else if (this.sec >= this.next) this.outbreak();
    for (const piece of this.pieces) {
      if (!this.gone) break;
      piece.node.position.addInPlace(this.spot.copyFrom(piece.velocity).scaleInPlace(dt));
      Quaternion.RotationAxisToRef(piece.axis, piece.rate * dt, this.step);
      this.step.multiplyToRef(piece.node.rotationQuaternion!, piece.node.rotationQuaternion!);
      const heat = Math.max(0, 1 - (this.sec - this.blastSec) / 6);
      piece.embers.forEach((ember, i) => (ember.visibility = heat * (0.75 + 0.25 * Math.sin(this.sec * (17 + i * 5) + i))));
    }
    for (const glow of this.glows) {
      if (glow.age < 0) continue;
      glow.age += dt;
      const t = glow.age / glow.life;
      if (t >= 1) {
        glow.age = -1;
        glow.mesh.setEnabled(false);
        continue;
      }
      glow.mesh.scaling.setAll(glow.size * (1 + glow.grow * (1 - (1 - t) ** 3)));
      glow.material.alpha = (1 - t) ** 2;
    }
  }

  dispose(): void {
    for (const system of [this.fire, this.smoke, this.sparks]) system?.dispose(false);
    for (const glow of this.glows) {
      glow.material.dispose(false, false);
      glow.mesh.dispose();
    }
    for (const piece of this.pieces) piece.node.dispose();
    for (const thing of this.made) thing.dispose();
    this.pieces.length = this.made.length = this.glows.length = 0;
  }

  /** A fire on the hull, or later among the pieces. */
  private outbreak(): void {
    const { spot } = this;
    if (this.gone) {
      const piece = this.pieces[Math.floor(Math.random() * this.pieces.length)];
      spot.copyFrom(piece ? piece.node.position : Vector3.ZeroReadOnly);
      spot.x += (Math.random() - 0.5) * 24;
      spot.y += (Math.random() - 0.5) * 12;
      this.next = this.sec + AFTER_GAP_SEC * (0.6 + Math.random());
    } else {
      spot.set(HULL.stern + Math.random() * (HULL.bow - HULL.stern), HULL.low + Math.random() * (HULL.high - HULL.low), (Math.random() < 0.7 ? 1 : -1) * HULL.flank);
      if (Math.random() < 0.3) spot.set(spot.x, HULL.high + 1, (Math.random() - 0.5) * HULL.flank);
      this.next = this.sec + FIRE_GAP_SEC * (1.25 - 0.75 * (this.sec / this.blastSec));
    }
    const size = 0.16 + Math.random() * 0.16;
    this.burst(spot, size, 3);
    this.flash(spot, 26 + size * 80, 0.35);
    this.onBlast(Vector3.TransformCoordinates(spot, this.node.getWorldMatrix()), size);
  }

  /** The whole ship. */
  private go(): void {
    this.gone = true;
    this.next = this.sec + 0.35;
    for (const mesh of this.hull) mesh.setEnabled(false);
    for (const piece of this.pieces) piece.node.setEnabled(true);
    // Behind the flash, the small fires make room for the big one.
    for (const system of [this.fire, this.smoke, this.sparks]) system?.reset();
    for (const x of [-38, 0, 36]) this.burst(this.spot.set(x, 3, 0), 1, 20);
    this.flash(this.spot.set(0, 4, 0), 230, 1.2);
    this.flash(this.spot.set(-34, 4, 4), 120, 0.55);
    this.flash(this.spot.set(32, 4, 4), 120, 0.7);
    const ring = this.glows[this.glows.length - 1]!;
    ring.mesh.position.set(0, 4, 0);
    ring.mesh.rotation.set(Math.PI / 2 - 0.35, 0.3, 0);
    ring.mesh.setEnabled(true);
    Object.assign(ring, { age: 0, life: 1.9, size: 40, grow: 9 });
    this.onBlast(Vector3.TransformCoordinates(Vector3.ZeroReadOnly, this.node.getWorldMatrix()), 1);
  }

  private flash(at: Vector3, size: number, life: number): void {
    const pool = this.glows.slice(0, -1);
    const glow = pool.find(({ age }) => age < 0) ?? pool.reduce((a, b) => (a.age / a.life > b.age / b.life ? a : b));
    glow.mesh.position.copyFrom(at);
    glow.mesh.setEnabled(true);
    Object.assign(glow, { age: 0, life, size, grow: 0.5 });
  }

  /** Fire, smoke and sparks at a point: `size` 1 fills a third of the ship. */
  private burst(at: Vector3, size: number, spread: number): void {
    const feed = (system: ParticleSystem | null, count: number, sizes: [number, number], life: [number, number], power: [number, number]): void => {
      if (!system) return;
      system.minEmitBox.set(at.x - spread, at.y - spread / 2, at.z - spread);
      system.maxEmitBox.set(at.x + spread, at.y + spread / 2, at.z + spread);
      [system.minSize, system.maxSize] = sizes;
      [system.minLifeTime, system.maxLifeTime] = life;
      [system.minEmitPower, system.maxEmitPower] = power;
      // At once: the next burst of this frame moves the box.
      system.manualEmitCount = Math.max(1, Math.round((system.getCapacity() / 260) * count));
      system.animate(true);
    };
    const big = 0.35 + size;
    feed(this.fire, 14 + size * 62, [5 + size * 7, 13 + size * 16], [0.4 + size * 0.4, 0.8 + size * 1.1], [4 * big, 30 * big]);
    feed(this.smoke, 14 + size * 60, [7 + size * 9, 16 + size * 22], [1.2 + size, 2.2 + size * 2], [2 * big, 15 * big]);
    feed(this.sparks, 18 + size * 60, [0.25, 0.7], [0.5, 1.2 + size * 1.6], [18, 40 + size * 70]);
  }

  /** Cut the drawn hull up now, out of sight, so that the blast itself costs nothing. */
  private tear(): void {
    const count = CUTS.length + 1;
    const away = [-1, -0.32, 0.34, 1];
    for (let i = 0; i < count; i++) {
      const middle = ((CUTS[i - 1] ?? HULL.stern - 8) + (CUTS[i] ?? HULL.bow + 14)) / 2;
      const node = new TransformNode(`carrier.piece.${i}`, this.scene);
      node.parent = this.node;
      node.position.set(middle, 3, 0);
      node.rotationQuaternion = Quaternion.Identity();
      node.setEnabled(false);
      const embers = [CUTS[i - 1], CUTS[i]].filter((cut) => cut !== undefined).map((cut) => {
        const { mesh } = this.glow(`ember.${i}`, getFlashTexture(this.scene), true, true);
        mesh.parent = node;
        mesh.position.set(cut - middle, 0, 0);
        mesh.scaling.setAll(46);
        mesh.setEnabled(true);
        return mesh;
      });
      this.pieces.push({
        node,
        embers,
        velocity: new Vector3(away[i]! * 12, [2.6, -3.4, 3.8, -2.2][i]!, [-2, 2.4, -1.2, 1.8][i]!),
        axis: new Vector3([0.3, 0.8, -0.6, 0.2][i]!, [0.4, 0.2, -0.3, -0.7][i]!, [0.9, -0.5, 0.7, -0.8][i]!).normalize(),
        rate: [0.17, 0.24, 0.21, 0.19][i]!,
      });
    }
    const toShip = this.node.getWorldMatrix().clone().invert();
    const point = new Vector3();
    for (const mesh of this.hull) {
      const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
      const indices = mesh.getIndices();
      if (!positions || !indices || !mesh.material) continue;
      mesh.computeWorldMatrix(true);
      const matrix = mesh.getWorldMatrix().multiply(toShip);
      const streams = [VertexBuffer.NormalKind, VertexBuffer.UVKind, VertexBuffer.ColorKind].map((kind) => mesh.getVerticesData(kind));
      const sorted: number[][] = this.pieces.map(() => []);
      const at = new Float32Array(positions.length);
      for (let v = 0; v < positions.length; v += 3) {
        Vector3.TransformCoordinatesFromFloatsToRef(positions[v]!, positions[v + 1]!, positions[v + 2]!, matrix, point);
        at.set([point.x, point.y, point.z], v);
      }
      for (let t = 0; t < indices.length; t += 3) {
        const mean = (axis: number): number => (at[indices[t]! * 3 + axis]! + at[indices[t + 1]! * 3 + axis]! + at[indices[t + 2]! * 3 + axis]!) / 3;
        sorted[pieceAt(mean(0), mean(1), mean(2))]!.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
      }
      const material = this.charred(mesh.material);
      sorted.forEach((triangles, i) => {
        if (triangles.length === 0) return;
        const { node } = this.pieces[i]!;
        const slot = new Map<number, number>();
        const data = new VertexData();
        data.indices = triangles.map((v) => {
          let to = slot.get(v);
          if (to === undefined) slot.set(v, (to = slot.size));
          return to;
        });
        const used = [...slot.keys()];
        const pick = (from: ArrayLike<number>, size: number): number[] => used.flatMap((v) => Array.from({ length: size }, (_, k) => from[v * size + k]!));
        const local = pick(at, 3);
        for (let v = 0; v < local.length; v += 3) {
          local[v]! -= node.position.x;
          local[v + 1]! -= node.position.y;
          local[v + 2]! -= node.position.z;
        }
        data.positions = local;
        const [normals, uvs, colors] = streams;
        // The model stands unturned in its node, so its normals are the ship's own.
        if (normals) data.normals = pick(normals, 3);
        if (uvs) data.uvs = pick(uvs, 2);
        if (colors) data.colors = pick(colors, colors.length / (positions.length / 3));
        const part = new Mesh(`carrier.piece.${i}.${mesh.name}`, this.scene);
        data.applyToMesh(part);
        part.parent = node;
        part.material = material;
        part.isPickable = false;
        if (mesh instanceof Mesh) part.sideOrientation = mesh.sideOrientation;
        part.hasVertexAlpha = false;
        // Now, not in the frame of the blast.
        material.forceCompilation(part);
      });
    }
  }

  /** The hull's own material, scorched, and seen from inside as well now that it is open. */
  private charred(material: NonNullable<AbstractMesh["material"]>): NonNullable<AbstractMesh["material"]> {
    const copy = material.clone(`${material.name}.torn`);
    if (!copy) return material;
    copy.backFaceCulling = false;
    if (copy instanceof PBRMaterial) {
      copy.twoSidedLighting = true;
      copy.albedoColor = copy.albedoColor.scale(0.5);
    }
    this.made.push({ dispose: () => copy.dispose(false, false) });
    return copy;
  }

  private cloud(name: string, capacity: number, emitter: Mesh): ParticleSystem {
    const system = this.system(name, capacity, emitter, getSmokeTexture(this.scene));
    system.isAnimationSheetEnabled = true;
    system.spriteCellWidth = system.spriteCellHeight = SMOKE_SPRITE.cell;
    system.startSpriteCellID = 0;
    system.endSpriteCellID = SMOKE_SPRITE.count - 1;
    system.spriteRandomStartCell = true;
    system.spriteCellChangeSpeed = 0;
    system.maxInitialRotation = Math.PI * 2;
    system.minAngularSpeed = -0.4;
    system.maxAngularSpeed = 0.4;
    return system;
  }

  private system(name: string, capacity: number, emitter: Mesh, texture: Texture): ParticleSystem {
    const system = new ParticleSystem(`fx.carrier.${name}`, Math.max(1, capacity), this.scene);
    system.particleTexture = texture;
    system.emitter = emitter;
    system.isLocal = true;
    system.emitRate = 0;
    system.manualEmitCount = 0;
    system.gravity = Vector3.Zero();
    system.direction1 = new Vector3(-1, -1, -1);
    system.direction2 = new Vector3(1, 1, 1);
    system.blendMode = ParticleSystem.BLENDMODE_ADD;
    return system;
  }

  private glow(name: string, shape: Texture, facing: boolean, kept = false): Glow {
    const material = new StandardMaterial(`mat.carrier.${name}`, this.scene);
    material.diffuseColor = Color3.Black();
    material.specularColor = Color3.Black();
    material.emissiveColor = kept ? new Color3(1, 0.42, 0.12) : new Color3(1, 0.8, 0.55);
    material.opacityTexture = shape;
    material.disableLighting = true;
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.alphaMode = Constants.ALPHA_ADD;
    const mesh = MeshBuilder.CreatePlane(`fx.carrier.${name}`, { size: 1 }, this.scene);
    if (facing) mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    mesh.material = material;
    mesh.parent = this.node;
    mesh.isPickable = false;
    mesh.setEnabled(false);
    if (kept) this.made.push(mesh, { dispose: () => material.dispose(false, false) });
    return { mesh, material, age: -1, life: 1, size: 1, grow: 0 };
  }
}
