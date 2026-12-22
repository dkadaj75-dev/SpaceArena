import {
  AbstractMesh,
  Color3,
  CubeTexture,
  Light,
  PointLight,
  ShadowGenerator,
  SpotLight,
  TransformNode,
  Vector3,
  type BaseTexture,
  type Scene,
} from "@babylonjs/core";
import { createLogger } from "@space-arena/shared";
import type { ModelMaster } from "../../core/AssetRegistry.js";
import { currentContextAudit } from "../../core/contextAudit.js";

const log = createLogger("HangarBay");

/** The prop the room is modelled as (tools/arena-kit/hangar.py). */
export const HANGAR_ROOM_PROP = "prop.menu-hangar";
/** The stand's moving deck, its own top at the model's origin. */
export const HANGAR_LIFT_PROP = "prop.menu-hangar-lift";
/** Pad radius the room was modelled around; it is scaled to the hull on show. */
const ROOM_PAD_RADIUS = 9;
/** How far the lift can travel under the ship's centre, in pad radii: its skirt stays inside the plinth. */
const LIFT_HIGH = -0.08;
const LIFT_LOW = -0.25;
/** How far out the camera may go, in pad radii: just inside the service towers. */
export const HANGAR_ROOM_REACH = 2.5;

/**
 * The physical hangar the ship is parked in (owner 2026-07-31).
 *
 * Before this the outfitting screen floated the hull in open space, which read
 * as "a model viewer" rather than "your ship, in a bay". A room gives the hull
 * a floor to sit on so its size is legible, and gives the orbit camera parallax
 * so rotating feels like walking around something.
 *
 * The room is a model whose light is baked into it, so it costs one draw per
 * material and none of the punctual lights: those are spent on the ship. The
 * reflections the hull wears are photographed from inside the same room, which
 * is what makes the two look like one place.
 */
export interface HangarBayOptions {
  /** Radius of the landing pad. Sized from the hull the bay is built around. */
  padRadius?: number;
  /** The loaded room. Absent, or resolving to null, leaves the ship on a bare lit stage. */
  room?: Promise<ModelMaster | null>;
  /** The loaded lift deck the ship stands on (see {@link HangarBay.standAt}). */
  lift?: Promise<ModelMaster | null>;
  /** Where the six faces of the room's reflection cube live: `<url>_px.jpg` and so on. */
  reflections?: string;
  /**
   * Build a rig this context can actually draw (see `core/contextAudit.ts`).
   * On a WebGL1/software/low-uniform context the full rig — four punctual
   * lights at the `maxSimultaneousLights` ceiling, PBR+IBL, and an ESM shadow
   * map that needs a float-renderable target — is the permutation most likely
   * to blow `MAX_FRAGMENT_UNIFORM_VECTORS` and fail to link, and Babylon's
   * answer to a failed link is to skip the draw in silence. A dimmer hangar
   * that draws beats a correctly-lit one that does not.
   */
  degraded?: boolean;
  /** Float/half-float render targets exist; the shadow map needs one. */
  floatRenderTargets?: boolean;
}

/**
 * The bay's light rig, in one place (owner 2026-08-22: "more light in the
 * hangar 3D view — the hull has to read").
 *
 * Four lights, and deliberately not five: `PBRMaterial` defaults to
 * `maxSimultaneousLights = 4`, so a fifth would not add light — it would
 * silently evict one of these from some materials.
 */
const RIG = {
  /** Warm front-left key: this is the light that shapes the hull. */
  keyIntensity: 3.6,
  /** Cool back-right rim, kept well under the key so the silhouette still reads. */
  rimIntensity: 3,
  /** Overhead work light — the ring over the pad, and the shadow caster. */
  overheadIntensity: 3.8,
  /** Deck bounce, so the underside is shaded rather than solid black. */
  bounceIntensity: 0.8,
  /**
   * Ambient/IBL gain for the visit. **Restored on dispose**, because it is a
   * SCENE property and the menu diorama sets its own (0.35 for a night sky) and
   * never puts it back — so a hangar opened straight from the menu used to
   * inherit a third of the ambient it was authored for. Owning the value for the
   * duration of the visit is what makes the bay's brightness its own.
   *
   * This and the cube's level are baked INTO the room's light (`CUBE_GAIN` in
   * hangar.py): change either and the room must be baked again.
   */
  environmentIntensity: 1.3,
  reflectionLevel: 1.2,
} as const;

export class HangarBay {
  readonly root: TransformNode;
  private readonly disposables: { dispose(): void }[] = [];
  private readonly previousEnvironment: BaseTexture | null;
  private readonly previousEnvironmentIntensity: number;
  private environment: CubeTexture | null = null;
  private readonly shadows: ShadowGenerator | null;
  private readonly lift: TransformNode;
  private readonly padRadius: number;
  private disposed = false;

  constructor(scene: Scene, parent: TransformNode, opts: HangarBayOptions = {}) {
    const padRadius = opts.padRadius ?? ROOM_PAD_RADIUS;
    // Boot publishes the audit; the option is the test/caller override.
    const audit = currentContextAudit();
    const degraded = opts.degraded ?? audit.degraded;
    if (degraded) log.warn("degraded graphics context — building the reduced bay rig", { reasons: audit.reasons });
    this.root = new TransformNode("hangarBay", scene);
    this.root.parent = parent;
    this.padRadius = padRadius;
    this.lift = new TransformNode("hangarBay.lift", scene);
    this.lift.parent = this.root;
    this.standAt(LIFT_LOW * padRadius);

    this.previousEnvironment = scene.environmentTexture;
    // Taken unconditionally, IBL cube or not: the intensity is what the menu
    // diorama leaves behind, and restoring it is the bay's job either way.
    this.previousEnvironmentIntensity = scene.environmentIntensity;
    scene.environmentIntensity = RIG.environmentIntensity;
    if (opts.reflections) this.loadReflections(scene, opts.reflections);

    // Everything is measured in pad radii, and RANGE-CLAMPED to the bay, which
    // is what keeps this a stage rig rather than a scene one — the arena lives
    // ~200 units away in the same scene, well outside any of these ranges, so a
    // match is lit by `SceneBuilder`'s rig exactly as it was before this screen
    // existed.
    const light = <T extends PointLight | SpotLight>(made: T, colour: Color3, intensity: number, range: number): T => {
      made.diffuse = colour;
      made.intensity = intensity;
      made.range = padRadius * range;
      // Fades over its range rather than by the inverse square, so a lamp does
      // the same work on every size of hull, and on every kind of material.
      made.falloffType = Light.FALLOFF_STANDARD;
      made.parent = this.root;
      this.disposables.push(made);
      return made;
    };
    const at = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).scaleInPlace(padRadius);

    const hullOnly: Light[] = [
      light(new PointLight("hangarBay.key", at(-1, 1.4, 1.6), scene), new Color3(1, 0.86, 0.72), RIG.keyIntensity, 9),
    ];
    // Rim and bounce are dropped on a degraded context: the clamp is to TWO
    // (key + overhead), which is the count that reliably links where four do not.
    if (!degraded) {
      hullOnly.push(
        light(new PointLight("hangarBay.rim", at(1.3, 0.6, -1.8), scene), new Color3(0.45, 0.66, 1), RIG.rimIntensity, 9),
        // Low bounce off the deck, so the hull's underside is not a silhouette.
        light(new PointLight("hangarBay.bounce", at(0, -0.46, 0.4), scene), new Color3(0.28, 0.42, 0.62), RIG.bounceIntensity, 4),
      );
    }
    // Overhead work light: what actually makes the hull read as lit FROM the
    // room rather than floodlit from nowhere, and the one light the room takes
    // too, so the ship's shadow falls across the pad.
    const overhead = light(
      new SpotLight("hangarBay.overhead", at(0, 2.4, 0.2), new Vector3(0, -1, -0.08), Math.PI / 2.4, 6, scene),
      new Color3(1, 0.95, 0.89), RIG.overheadIntensity, 8,
    );

    // One 512px blurred map is enough to ground the displayed ship. It is
    // deliberately attached only to the work light: extra maps are costly and
    // make the stage unstable on integrated/mobile GPUs.
    //
    // Skipped outright on a degraded context, and also when no float/half-float
    // render target exists — an exponential shadow map REQUIRES one, and asking
    // for it anyway is how a whole material permutation stops linking.
    if (!degraded && (opts.floatRenderTargets ?? audit.floatRenderTargets)) {
      // Depth spans the drop from the lamp to the deck. Left alone it spans the
      // camera's whole view distance, and the shadow is lost in the rounding.
      overhead.shadowMinZ = padRadius;
      overhead.shadowMaxZ = padRadius * 3.4;
      const shadows = new ShadowGenerator(512, overhead);
      shadows.useBlurExponentialShadowMap = true;
      shadows.blurKernel = 8;
      // The map stores exp(-scale * depth). At the default 30 that is below the
      // smallest half-float for anything near the deck, and the shadow vanishes.
      shadows.depthScale = 10;
      this.shadows = shadows;
      // Release the render target before its casters/receivers go away.
      this.disposables.unshift(shadows);
    } else {
      this.shadows = null;
    }

    const furnish = (model: Promise<ModelMaster | null> | undefined, under: TransformNode): void => {
      void model?.then((master) => {
        if (!master || this.disposed) return;
        // Clones, not instances: a light excludes whole meshes, and an instance
        // answers with its master's light list.
        const piece = master.instantiateHierarchy(under, { doNotInstantiate: true });
        if (!piece) return;
        piece.setEnabled(true);
        piece.scaling.setAll(padRadius / ROOM_PAD_RADIUS);
        for (const mesh of [piece, ...piece.getChildMeshes(false)]) {
          if (!(mesh instanceof AbstractMesh)) continue;
          mesh.isPickable = false;
          mesh.receiveShadows = this.shadows !== null;
          for (const each of hullOnly) each.excludedMeshes.push(mesh);
        }
      });
    };
    furnish(opts.room, this.root);
    furnish(opts.lift, this.lift);
  }

  /** Raise or lower the lift so its deck meets the ship's feet at `y`, measured from the ship's centre. */
  standAt(y: number): void {
    this.lift.position.y = Math.min(LIFT_HIGH * this.padRadius, Math.max(LIFT_LOW * this.padRadius, y));
  }

  /**
   * The room, as the hull reflects it. Only handed to the scene once it has
   * arrived: a material whose environment never loads is never ready, and a
   * lost JPEG must not take the ship with it.
   */
  private loadReflections(scene: Scene, url: string): void {
    // NullEngine has no WebGL texture backend. Keeping this guard lets the
    // lifecycle tests exercise every other owned resource without faking IBL.
    if (!scene.getEngine().getRenderingCanvas()) return;
    const files = ["px", "py", "pz", "nx", "ny", "nz"].map((face) => `${url}_${face}.jpg`);
    const cube = new CubeTexture("", scene, null, false, files, () => {
      if (!this.disposed) scene.environmentTexture = cube;
    }, () => log.warn("hangar reflections failed to load — the hull keeps the scene's own", { url }));
    cube.level = RIG.reflectionLevel;
    this.environment = cube;
  }

  /** Register the current hull after it exists; keeps the shadow map scoped to the bay. */
  addShadowCaster(mesh: AbstractMesh): void {
    this.shadows?.addShadowCaster(mesh, true);
  }

  dispose(): void {
    this.disposed = true;
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    const scene = this.root.getScene();
    if (this.environment && scene.environmentTexture === this.environment) scene.environmentTexture = this.previousEnvironment;
    // Hand the ambient gain back too — leaving the bay's brighter value behind
    // would light the next arena with the hangar's rig (the exact bug this took
    // over from the menu diorama).
    scene.environmentIntensity = this.previousEnvironmentIntensity;
    this.environment?.dispose();
    // The room's materials are the registry's, shared with the arena: they stay.
    this.root.dispose();
  }
}
