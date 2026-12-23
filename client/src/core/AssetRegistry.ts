import {
  Color3,
  Matrix,
  Mesh,
  MeshBuilder,
  MultiMaterial,
  PBRMaterial,
  SceneLoader,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
  type AbstractMesh,
  type BaseTexture,
  type Material,
  type Node,
  type Scene,
} from "@babylonjs/core";
import { createLogger, type AsteroidConfig, type ModuleConfig, type Palette, type RenderRecipe } from "@space-arena/shared";
import { buildRockGeometry, buildRockMaterial, preloadRockTextures } from "./rockMesh.js";
import { applyThrustGlowToMesh } from "./thrustGlow.js";

const log = createLogger("AssetRegistry");

/**
 * The glTF importer registers itself with `SceneLoader` as a side effect of
 * being evaluated, so it only has to exist by the time a model is actually
 * loaded. Importing it dynamically (ROADMAP §11 6.3) keeps ~1 MB of loader code
 * out of the initial payload — it lands in the `babylon-loaders` chunk and is
 * fetched on the first {@link AssetRegistry.ensureModel} call. Memoized: the
 * promise is created once and every later load awaits the same one.
 */
let glTFLoaderReady: Promise<unknown> | null = null;
function ensureGlTFLoader(): Promise<unknown> {
  glTFLoaderReady ??= (() => {
    // KHR_materials_transmission builds a TransmissionHelper for ANY
    // transmissionFactor > 0. That allocates a 1024x1024 HALF_FLOAT MSAAx4
    // mipmapped `opaqueSceneTexture` and — the expensive part — subscribes to
    // `scene.onNewMeshAddedObservable`, so its extra opaque render list keeps
    // absorbing every ship, asteroid and terrain chunk that spawns afterwards.
    // The entire shipped use of it is `ArmoredGlass` on
    // prop.lunar-rift-he3-plant at factor 0.15: a second full opaque pass, for a
    // window. With the helper off Babylon falls back to the material's own
    // `alphaMode: BLEND`, so the glass reads as flat 15% alpha instead of
    // refracting — a deliberate trade, and the cleaner long-term fix is to strip
    // the extension in the offline bake.
    //
    // Registered inside the memoized initializer so exactly one observer is ever
    // added, and added synchronously BEFORE the dynamic import resolves.
    SceneLoader.OnPluginActivatedObservable.add((plugin) => {
      if (plugin.name !== "gltf") return;
      // Not on ISceneLoaderPlugin; a value import of GLTFFileLoader would pull
      // the ~1 MB loaders chunk back into the initial payload (ROADMAP §11 6.3).
      (plugin as unknown as { dontUseTransmissionHelper: boolean }).dontUseTransmissionHelper = true;
    });
    return import("@babylonjs/loaders/glTF");
  })();
  return glTFLoaderReady;
}

/** Waits before the second and third attempt at a model. */
const MODEL_RETRY_MS = [600, 2500];

/**
 * Fetch and decode one GLB, trying again when it fails for a reason that can
 * pass: a phone drops requests on a busy Wi-Fi link, and runs short of memory
 * while several hulls decode at once. A file the server says is not there stays
 * failed.
 */
async function importModel(scene: Scene, path: string): Promise<{ meshes: AbstractMesh[] }> {
  await ensureGlTFLoader();
  const slash = path.lastIndexOf("/") + 1;
  for (let attempt = 0; ; attempt++) {
    try {
      return await SceneLoader.ImportMeshAsync(
        "",
        `${import.meta.env.BASE_URL}content/${path.slice(0, slash)}`,
        path.slice(slash),
        scene,
      );
    } catch (error) {
      const wait = MODEL_RETRY_MS[attempt];
      if (wait === undefined || scene.isDisposed || !/status|network|load|memory|decode/i.test(String(error)) || /\b40[34]\b/.test(String(error))) {
        throw error;
      }
      log.warn(`model "${path}" did not load, trying again: ${String(error)}`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** Builds a disabled master mesh for a given palette. Never called per-instance. */
type RecipeBuilder = (scene: Scene, palette: Palette) => Mesh;

/** Deterministic pseudo-random, seeded per-vertex so a recipe looks stable across rebuilds. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function colorFromHex(hex: string | undefined, fallback: Color3): Color3 {
  if (!hex) return fallback;
  try {
    return Color3.FromHexString(hex);
  } catch {
    return fallback;
  }
}

function paletteKey(palette: Palette): string {
  return Object.entries(palette)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("|");
}

/**
 * `procedural.arrowhead` — the ship recipe. Reads well from directly above
 * (the only camera angle that matters in Phase 0): elongated hull, swept
 * wings, a small cockpit bump, and two engine nubs at the rear.
 */
function buildArrowhead(scene: Scene, palette: Palette): Mesh {
  const primary = colorFromHex(palette.primary, new Color3(0.18, 0.44, 0.72));
  const accent = colorFromHex(palette.accent, new Color3(0.34, 0.85, 1.0));

  const hullMat = new StandardMaterial(`mat.arrowhead.${paletteKey(palette)}`, scene);
  hullMat.diffuseColor = primary;
  hullMat.specularColor = Color3.Black();
  hullMat.emissiveColor = accent.scale(0.15);

  // Hull: a stretched, tapered box-ish cylinder standing in for a fuselage.
  const hull = MeshBuilder.CreateCylinder(
    "arrowhead.hull",
    { diameterTop: 0.1, diameterBottom: 1.1, height: 3.2, tessellation: 6 },
    scene,
  );
  hull.rotation.x = Math.PI / 2; // nose points +Z
  hull.bakeCurrentTransformIntoVertices();

  // Wings: two flattened, swept-back triangular boxes.
  const wingL = MeshBuilder.CreateBox("arrowhead.wingL", { width: 2.4, height: 0.12, depth: 1.0 }, scene);
  wingL.position.set(-1.1, 0, -0.6);
  wingL.rotation.y = -0.35;
  wingL.bakeCurrentTransformIntoVertices();

  const wingR = wingL.clone("arrowhead.wingR");
  wingR.position.set(1.1, 0, -0.6);
  wingR.rotation.y = 0.35;
  wingR.bakeCurrentTransformIntoVertices();

  // Cockpit bump: small sphere forward of center, emissive accent.
  const cockpit = MeshBuilder.CreateSphere("arrowhead.cockpit", { diameter: 0.5, segments: 8 }, scene);
  cockpit.position.set(0, 0.2, 0.6);
  cockpit.scaling.set(1, 0.6, 1.3);
  cockpit.bakeCurrentTransformIntoVertices();

  // Two engine nubs at the rear.
  const engineL = MeshBuilder.CreateCylinder(
    "arrowhead.engineL",
    { diameter: 0.32, height: 0.5, tessellation: 8 },
    scene,
  );
  engineL.rotation.x = Math.PI / 2;
  engineL.position.set(-0.4, 0, -1.6);
  engineL.bakeCurrentTransformIntoVertices();

  const engineR = engineL.clone("arrowhead.engineR");
  engineR.position.set(0.4, 0, -1.6);
  engineR.bakeCurrentTransformIntoVertices();

  const merged = Mesh.MergeMeshes(
    [hull, wingL, wingR, cockpit, engineL, engineR],
    true,
    true,
    undefined,
    false,
    true,
  )!;
  merged.name = "master.procedural.arrowhead";
  merged.material = hullMat;
  merged.setEnabled(false);
  return merged;
}

/**
 * `procedural.brawler` — chunky twin-hull ship recipe (ROADMAP 4 task 1). Two
 * short, wide tapered hulls side by side joined by a wide spine/nose plate and
 * a single broad rear engine block: reads wide and tanky from directly above,
 * distinct from the arrowhead's single tapered fuselage.
 */
function buildBrawler(scene: Scene, palette: Palette): Mesh {
  const primary = colorFromHex(palette.primary, new Color3(0.72, 0.33, 0.18));
  const accent = colorFromHex(palette.accent, new Color3(1.0, 0.7, 0.34));

  const hullMat = new StandardMaterial(`mat.brawler.${paletteKey(palette)}`, scene);
  hullMat.diffuseColor = primary;
  hullMat.specularColor = Color3.Black();
  hullMat.emissiveColor = accent.scale(0.12);

  // Twin hulls: two short, wide tapered cylinders side by side.
  const hullL = MeshBuilder.CreateCylinder(
    "brawler.hullL",
    { diameterTop: 0.5, diameterBottom: 1.3, height: 3.0, tessellation: 8 },
    scene,
  );
  hullL.rotation.x = Math.PI / 2;
  hullL.position.set(-0.9, 0, 0);
  hullL.bakeCurrentTransformIntoVertices();

  const hullR = hullL.clone("brawler.hullR");
  hullR.position.set(0.9, 0, 0);
  hullR.bakeCurrentTransformIntoVertices();

  // Central spine plate binding the two hulls together — reinforces the wide read.
  const spine = MeshBuilder.CreateBox("brawler.spine", { width: 2.2, height: 0.35, depth: 1.6 }, scene);
  spine.position.set(0, 0, -0.1);
  spine.bakeCurrentTransformIntoVertices();

  // Forward armor bridge.
  const nose = MeshBuilder.CreateBox("brawler.nose", { width: 1.6, height: 0.3, depth: 0.9 }, scene);
  nose.position.set(0, 0, 1.6);
  nose.bakeCurrentTransformIntoVertices();

  // One broad rear engine block spanning both hulls, plus two engine nubs.
  const engineBlock = MeshBuilder.CreateBox("brawler.engineBlock", { width: 2.4, height: 0.4, depth: 0.6 }, scene);
  engineBlock.position.set(0, 0, -1.9);
  engineBlock.bakeCurrentTransformIntoVertices();

  const engineL = MeshBuilder.CreateCylinder(
    "brawler.engineL",
    { diameter: 0.5, height: 0.4, tessellation: 8 },
    scene,
  );
  engineL.rotation.x = Math.PI / 2;
  engineL.position.set(-0.9, 0, -2.15);
  engineL.bakeCurrentTransformIntoVertices();

  const engineR = engineL.clone("brawler.engineR");
  engineR.position.set(0.9, 0, -2.15);
  engineR.bakeCurrentTransformIntoVertices();

  const merged = Mesh.MergeMeshes(
    [hullL, hullR, spine, nose, engineBlock, engineL, engineR],
    true,
    true,
    undefined,
    false,
    true,
  )!;
  merged.name = "master.procedural.brawler";
  merged.material = hullMat;
  merged.setEnabled(false);
  return merged;
}

/**
 * `procedural.support` — rounded medium hull with side pods (ROADMAP 4 task
 * 1). An elongated ellipsoid core with two small rounded pods on thin arms:
 * reads rounded/utility-leaning from above, distinct from both the pointed
 * arrowhead and the wide brawler.
 */
function buildSupport(scene: Scene, palette: Palette): Mesh {
  const primary = colorFromHex(palette.primary, new Color3(0.18, 0.72, 0.48));
  const accent = colorFromHex(palette.accent, new Color3(0.48, 1.0, 0.82));

  const hullMat = new StandardMaterial(`mat.support.${paletteKey(palette)}`, scene);
  hullMat.diffuseColor = primary;
  hullMat.specularColor = Color3.Black();
  hullMat.emissiveColor = accent.scale(0.15);

  // Central rounded hull: elongated ellipsoid via a non-uniformly scaled sphere.
  const core = MeshBuilder.CreateSphere(
    "support.core",
    { diameterX: 1.3, diameterY: 0.6, diameterZ: 2.6, segments: 10 },
    scene,
  );
  core.bakeCurrentTransformIntoVertices();

  // Two thin connecting arms out to rounded side pods.
  const armL = MeshBuilder.CreateBox("support.armL", { width: 1.0, height: 0.14, depth: 0.28 }, scene);
  armL.position.set(-0.8, 0, -0.1);
  armL.bakeCurrentTransformIntoVertices();
  const armR = armL.clone("support.armR");
  armR.position.set(0.8, 0, -0.1);
  armR.bakeCurrentTransformIntoVertices();

  const podL = MeshBuilder.CreateSphere("support.podL", { diameter: 0.7, segments: 8 }, scene);
  podL.scaling.set(1, 0.7, 1.4);
  podL.position.set(-1.35, 0, -0.1);
  podL.bakeCurrentTransformIntoVertices();
  const podR = podL.clone("support.podR");
  podR.position.set(1.35, 0, -0.1);
  podR.bakeCurrentTransformIntoVertices();

  // Small forward sensor bump.
  const nose = MeshBuilder.CreateSphere("support.nose", { diameter: 0.35, segments: 8 }, scene);
  nose.scaling.set(1, 0.7, 1.1);
  nose.position.set(0, 0.1, 1.4);
  nose.bakeCurrentTransformIntoVertices();

  const merged = Mesh.MergeMeshes([core, armL, armR, podL, podR, nose], true, true, undefined, false, true)!;
  merged.name = "master.procedural.support";
  merged.material = hullMat;
  merged.setEnabled(false);
  return merged;
}

/**
 * `procedural.module.<family>` — small per-family hardpoint module meshes
 * (ROADMAP §9 4.6/socket rendering). Attached at a hardpoint socket transform
 * by {@link import("../game/ShipSocketRig.js").ShipSocketRig}; shape alone
 * should read the family at a glance: laser = thin barrel, kinetic = boxy
 * cannon, missile = tube rack, shield = dome nub, boost = thruster cone,
 * disruptor = emitter dish, repair = ringed canister, utility = small box. `palette.primary` is the ship's accent color so the
 * module reads as part of that ship (see ShipSocketRig).
 */
function buildModuleFamily(scene: Scene, palette: Palette, family: string): Mesh {
  const tint = colorFromHex(palette.primary, new Color3(0.6, 0.65, 0.72));

  const mat = new StandardMaterial(`mat.module.${family}.${paletteKey(palette)}`, scene);
  mat.diffuseColor = Color3.Black();
  mat.specularColor = Color3.Black();
  mat.emissiveColor = tint;

  let mesh: Mesh;
  switch (family) {
    case "laser": {
      mesh = MeshBuilder.CreateCylinder("module.laser", { diameter: 0.12, height: 0.8, tessellation: 8 }, scene);
      mesh.rotation.x = Math.PI / 2;
      mesh.bakeCurrentTransformIntoVertices();
      break;
    }
    case "kinetic": {
      const body = MeshBuilder.CreateBox("module.kinetic.body", { width: 0.34, height: 0.28, depth: 0.5 }, scene);
      const barrel = MeshBuilder.CreateCylinder(
        "module.kinetic.barrel",
        { diameter: 0.14, height: 0.5, tessellation: 8 },
        scene,
      );
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0, 0.4);
      barrel.bakeCurrentTransformIntoVertices();
      mesh = Mesh.MergeMeshes([body, barrel], true, true, undefined, false, true)!;
      break;
    }
    case "missile": {
      const rack = MeshBuilder.CreateBox("module.missile.rack", { width: 0.4, height: 0.22, depth: 0.5 }, scene);
      const tubeL = MeshBuilder.CreateCylinder(
        "module.missile.tubeL",
        { diameter: 0.12, height: 0.6, tessellation: 6 },
        scene,
      );
      tubeL.rotation.x = Math.PI / 2;
      tubeL.position.set(-0.11, 0.12, 0.05);
      tubeL.bakeCurrentTransformIntoVertices();
      const tubeR = tubeL.clone("module.missile.tubeR");
      tubeR.position.set(0.11, 0.12, 0.05);
      tubeR.bakeCurrentTransformIntoVertices();
      mesh = Mesh.MergeMeshes([rack, tubeL, tubeR], true, true, undefined, false, true)!;
      break;
    }
    case "shield": {
      mesh = MeshBuilder.CreateSphere("module.shield.dome", { diameter: 0.5, segments: 8, slice: 0.5 }, scene);
      break;
    }
    case "boost": {
      mesh = MeshBuilder.CreateCylinder(
        "module.boost.cone",
        { diameterTop: 0.08, diameterBottom: 0.32, height: 0.5, tessellation: 8 },
        scene,
      );
      mesh.rotation.x = -Math.PI / 2; // flare points aft (-Z)
      mesh.bakeCurrentTransformIntoVertices();
      break;
    }
    case "disruptor": {
      // Slowing ray: a stubby emitter behind a wide dish, so it reads as
      // "projects something" rather than "shoots something" at a glance.
      const body = MeshBuilder.CreateBox("module.disruptor.body", { width: 0.26, height: 0.22, depth: 0.32 }, scene);
      const dish = MeshBuilder.CreateCylinder(
        "module.disruptor.dish",
        { diameterTop: 0.44, diameterBottom: 0.12, height: 0.26, tessellation: 10 },
        scene,
      );
      dish.rotation.x = Math.PI / 2; // mouth forward (+Z)
      dish.position.set(0, 0, 0.28);
      dish.bakeCurrentTransformIntoVertices();
      mesh = Mesh.MergeMeshes([body, dish], true, true, undefined, false, true)!;
      break;
    }
    case "repair": {
      // Repair field: a squat canister with a ring around it — the shape of a
      // thing that fills the space around the hull instead of pointing at one.
      const canister = MeshBuilder.CreateCylinder(
        "module.repair.canister",
        { diameter: 0.3, height: 0.34, tessellation: 10 },
        scene,
      );
      const ring = MeshBuilder.CreateTorus("module.repair.ring", { diameter: 0.46, thickness: 0.05, tessellation: 12 }, scene);
      mesh = Mesh.MergeMeshes([canister, ring], true, true, undefined, false, true)!;
      break;
    }
    case "utility":
    default: {
      mesh = MeshBuilder.CreateBox("module.utility.box", { width: 0.3, height: 0.24, depth: 0.3 }, scene);
      break;
    }
  }
  mesh.name = `master.procedural.module.${family}`;
  mesh.material = mat;
  mesh.setEnabled(false);
  return mesh;
}

/**
 * Icosphere + per-vertex noise displacement, shared by both asteroid recipes.
 * `subdivisions` and `displacement` let the small and large rock recipes reuse
 * one builder with different roughness while keeping materials shared per
 * palette.
 */
function buildRock(
  scene: Scene,
  palette: Palette,
  name: string,
  subdivisions: number,
  displacement: number,
  seed: number,
): Mesh {
  const primary = colorFromHex(palette.primary, new Color3(0.35, 0.32, 0.29));
  const accent = colorFromHex(palette.accent, new Color3(0.49, 0.45, 0.4));

  const mat = new StandardMaterial(`mat.${name}.${paletteKey(palette)}`, scene);
  mat.diffuseColor = primary;
  mat.emissiveColor = accent.scale(0.05);
  mat.specularColor = Color3.Black();

  const mesh = MeshBuilder.CreateIcoSphere(
    `master.${name}`,
    { radius: 1, subdivisions, flat: true },
    scene,
  );

  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  if (positions) {
    const rand = mulberry32(seed);
    for (let i = 0; i < positions.length; i += 3) {
      const nx = positions[i] ?? 0;
      const ny = positions[i + 1] ?? 0;
      const nz = positions[i + 2] ?? 0;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      const noise = 1 + (rand() - 0.5) * 2 * displacement;
      positions[i] = (nx / len) * len * noise;
      positions[i + 1] = (ny / len) * len * noise;
      positions[i + 2] = (nz / len) * len * noise;
    }
    mesh.updateVerticesData(VertexBuffer.PositionKind, positions);
    mesh.createNormals(false);
  }

  mesh.material = mat;
  mesh.setEnabled(false);
  return mesh;
}

/**
 * LOD distances for asteroid masters (§10 5.6). Set by the active quality tier;
 * `0` on a level disables it. Distances are camera→mesh in world units and the
 * tactical camera radius is clamped to 30-90 (the dev editor goes to 300), so
 * the band is known up front — which is what makes LOD a cheap win here.
 */
export interface AsteroidLod {
  lodMediumDistance: number;
  lodLowDistance: number;
  lodCullDistance: number;
  /**
   * Ignore `render.model` and draw the procedural recipe (quality tier knob —
   * see `quality.asteroids.proceduralOnly`). Omitted = models are used.
   */
  proceduralOnly?: boolean;
}

/**
 * A master to instance an asteroid from, plus the factor turning the sim's
 * world-unit collider radius into instance scaling. Procedural rock masters are
 * unit-radius (`radiusScale` 1); a GLB master has its `modelScale` already baked
 * into its vertices, so it scales by `radius / modelScale` — with the authored
 * convention that a model is normalized to max radial extent 1 and `modelScale`
 * equals the config's collider radius, that lands at 1 for an unscaled placement.
 */
export interface AsteroidMaster {
  mesh: Mesh;
  radiusScale: number;
}

/**
 * The rock recipes, and everything needed to rebuild one at a lower
 * subdivision count for an LOD level. Keyed by recipe id, so a content pack
 * adding a rock recipe opts into asteroid LOD by NAME — and an asteroid
 * config with a `render.model` opts in through its own fallback `recipe`,
 * which is exactly the palette-matched stand-in we want at distance.
 */
interface RockRecipe {
  subdivisions: number;
  displacement: number;
  seed: number;
  /** Subdivision counts for the lodMedium / lodLow stand-ins. */
  lodMedium: number;
  lodLow: number;
}

/**
 * The rock radius the quality tiers' LOD distances are authored against; a
 * model master's distances scale by `modelScale / LOD_REFERENCE_RADIUS` (see
 * {@link AssetRegistry.applyAsteroidLod}).
 */
export const LOD_REFERENCE_RADIUS = 4;

/** Icosphere subdivisions a shaped rock is tessellated at when it authors none. */
const DEFAULT_ROCK_DETAIL = 3;

const ROCK_RECIPES: Record<string, RockRecipe> = {
  "procedural.rock-small": { subdivisions: 2, displacement: 0.18, seed: 1337, lodMedium: 1, lodLow: 1 },
  "procedural.rock-large": { subdivisions: 3, displacement: 0.28, seed: 9001, lodMedium: 2, lodLow: 1 },
};

/** A shared GLB master this registry hung asteroid LOD levels on. */
interface ModelLodTarget {
  master: Mesh;
  /** The config's fallback rock recipe — the source of the LOD stand-ins. */
  recipeId: string;
  palette: Palette;
  /** The master's baked `modelScale`. */
  unitRadius: number;
}

export type ModelMaster = Mesh | TransformNode;

/** One component of a hull's `render.breakup` model, centred on its own middle. */
export interface BreakupPart {
  readonly name: string;
  /** Hull material this part wears; the parts file itself carries no textures. */
  readonly materialName: string;
  readonly mesh: Mesh;
  /** Where the part's middle sits on the intact ship, ship space. */
  readonly home: Vector3;
  /** Exploded-view displacement, ship space. */
  readonly offset: Vector3;
  readonly radius: number;
}

export interface EnsureModelOptions {
  /** Keep imported visual parts as independently-cullable children. */
  mergeParts?: boolean;
}

/** Cache key for a GLB master: one entry per path, baked transform, and hierarchy mode. */
function modelKey(render: RenderRecipe, mergeParts = true): string {
  return `${render.model}::s${render.modelScale ?? 1}::r${render.modelRotationY ?? 0}::${mergeParts ? "merged" : "parts"}`;
}

/** Resolve old modules to their established per-family procedural master. */
function breakupKey(render: RenderRecipe): string {
  return `${render.breakup?.model}::s${render.modelScale ?? 1}::r${render.modelRotationY ?? 0}`;
}

export function moduleRenderRecipe(module: Pick<ModuleConfig, "family" | "render">, fallbackPalette: Palette = {}): RenderRecipe {
  return module.render ?? {
    recipe: `procedural.module.${module.family}`,
    palette: fallbackPalette,
  };
}

/** Builds a rock recipe at its authored detail, or at an explicit LOD subdivision count. */
function buildRockRecipe(scene: Scene, palette: Palette, recipeId: string, subdivisions?: number): Mesh {
  const rock = ROCK_RECIPES[recipeId]!;
  return buildRock(scene, palette, recipeId, subdivisions ?? rock.subdivisions, rock.displacement, rock.seed);
}

/** Namespace every module without an authored `render` block falls back into. */
const MODULE_RECIPE_PREFIX = "procedural.module.";

/**
 * The authored fallback for `procedural.module.<family>`.
 *
 * {@link moduleRenderRecipe} mints this id for EVERY module that ships no
 * `render` block, over the whole `family` vocabulary — including the families
 * with no bespoke silhouette yet (engine, generator, hull, countermeasure,
 * sensors). Those are a known placeholder, not a content error, and
 * {@link buildModuleFamily}'s `default` case is the box they are *supposed* to
 * get, so resolving them here keeps the log honest: five "unknown render
 * recipe" warnings on every re-sync trained the eye to skip the one that would
 * mean a genuinely mistyped recipe id.
 *
 * Families WITH a silhouette stay listed in {@link RECIPES} above this — the
 * table is the authority, this is only its tail.
 */
function moduleFamilyRecipe(recipeId: string): RecipeBuilder | undefined {
  if (!recipeId.startsWith(MODULE_RECIPE_PREFIX)) return undefined;
  const family = recipeId.slice(MODULE_RECIPE_PREFIX.length);
  return family ? (scene, palette) => buildModuleFamily(scene, palette, family) : undefined;
}

const RECIPES: Record<string, RecipeBuilder> = {
  "procedural.arrowhead": buildArrowhead,
  "procedural.brawler": buildBrawler,
  "procedural.support": buildSupport,
  "procedural.rock-small": (scene, palette) => buildRockRecipe(scene, palette, "procedural.rock-small"),
  "procedural.rock-large": (scene, palette) => buildRockRecipe(scene, palette, "procedural.rock-large"),
  "procedural.module.laser": (scene, palette) => buildModuleFamily(scene, palette, "laser"),
  "procedural.module.kinetic": (scene, palette) => buildModuleFamily(scene, palette, "kinetic"),
  "procedural.module.missile": (scene, palette) => buildModuleFamily(scene, palette, "missile"),
  "procedural.module.shield": (scene, palette) => buildModuleFamily(scene, palette, "shield"),
  "procedural.module.disruptor": (scene, palette) => buildModuleFamily(scene, palette, "disruptor"),
  "procedural.module.repair": (scene, palette) => buildModuleFamily(scene, palette, "repair"),
  "procedural.module.boost": (scene, palette) => buildModuleFamily(scene, palette, "boost"),
  "procedural.module.utility": (scene, palette) => buildModuleFamily(scene, palette, "utility"),
};

/**
 * Maps render-recipe ids to procedural builder functions. Master meshes are
 * cached per (recipe, palette) key — disabled, never rendered directly —
 * so callers clone/instance/thin-instance from them and materials are never
 * duplicated per game-object instance.
 */
export class AssetRegistry {
  private readonly cache = new Map<string, Mesh>();
  /** LOD variants built alongside a master, disposed with it. */
  private readonly lodMeshes = new Map<string, Mesh[]>();
  /**
   * GLB asteroid masters this registry has attached LOD levels to. They are NOT
   * in `cache` — model masters are shared per-scene across every registry — so
   * they need their own list for re-applying on a tier switch and for detaching
   * on dispose (a dangling LOD level would outlive us on a mesh we don't own).
   */
  private readonly modelLodTargets = new Map<string, ModelLodTarget>();
  /**
   * Shaped rock masters (see {@link AssetRegistry.getShapedAsteroidMaster}) and
   * the config each was tessellated from, so a quality-tier switch can rebuild
   * their LOD ladder out of the same shape rather than an unrelated icosphere.
   */
  private readonly shapeLodTargets = new Map<string, AsteroidConfig>();
  /** Generic authored LOD clones attached per independently-cullable base part. */
  private readonly authoredLodMeshes = new Map<Mesh, Mesh[]>();
  private asteroidLod: AsteroidLod | null = null;
  /** True only while this registry is staging a hull in an IBL-lit hangar. */
  private hangarMaterialMode = false;

  /**
   * GLB master meshes, shared across every AssetRegistry on the same scene
   * (ViewManager, ShipManager, Hangar each construct their own registry —
   * a model must load once, not once per consumer). `null` marks a failed
   * load so we don't retry every frame.
   */
  private static readonly modelMasters = new WeakMap<Scene, Map<string, ModelMaster | null>>();
  private static readonly modelLoads = new WeakMap<Scene, Map<string, Promise<ModelMaster | null>>>();
  private static readonly modelRenderMeta = new WeakMap<ModelMaster, RenderRecipe>();
  /** The authored PBR values survive the match-safe fallback applied below. */
  private static readonly pbrAuthoring = new WeakMap<Scene, Map<PBRMaterial, { metallic: number; roughness: number }>>();
  /** Canonical imported PBR slots, shared across separately-authored GLBs. */
  private static readonly canonicalPbrMaterials = new WeakMap<Scene, Map<string, PBRMaterial>>();

  /** Debris parts per breakup model and scale, shared per scene like {@link modelMasters}. */
  private static readonly breakupSets = new WeakMap<Scene, Map<string, BreakupPart[]>>();
  private static readonly breakupLoads = new WeakMap<Scene, Map<string, Promise<void>>>();
  /** Heaviest hull levels this device never loads (`quality.scene.ships.skipLevels`). */
  private static readonly skippedLevels = new WeakMap<Scene, number>();

  constructor(private readonly scene: Scene) {}

  /** Start hulls loaded from now on at a lighter level. Masters already loaded stay as they are. */
  static setSkippedHullLevels(scene: Scene, levels: number): void {
    AssetRegistry.skippedLevels.set(scene, levels);
  }

  /** Let models that failed to load be tried again, at the next match launch. */
  static forgetFailedModels(scene: Scene): void {
    const masters = AssetRegistry.sceneMap(AssetRegistry.modelMasters, scene);
    for (const [key, master] of masters) if (master === null) masters.delete(key);
  }

  /** The model file this device uses for a hull: the authored one, or a lighter level of it. */
  private hullModel(render: RenderRecipe): RenderRecipe {
    const lods = render.lods ?? [];
    const skip = Math.min(AssetRegistry.skippedLevels.get(this.scene) ?? 0, lods.length);
    return skip > 0 ? { ...render, model: lods[skip - 1]!.model, lods: lods.slice(skip) } : render;
  }

  private static sceneMap<T>(store: WeakMap<Scene, Map<string, T>>, scene: Scene): Map<string, T> {
    let m = store.get(scene);
    if (!m) {
      m = new Map();
      store.set(scene, m);
    }
    return m;
  }

  private static authoredPbr(scene: Scene): Map<PBRMaterial, { metallic: number; roughness: number }> {
    let materials = AssetRegistry.pbrAuthoring.get(scene);
    if (!materials) {
      materials = new Map();
      AssetRegistry.pbrAuthoring.set(scene, materials);
    }
    return materials;
  }

  private static canonicalPbr(scene: Scene): Map<string, PBRMaterial> {
    let materials = AssetRegistry.canonicalPbrMaterials.get(scene);
    if (!materials) {
      materials = new Map();
      AssetRegistry.canonicalPbrMaterials.set(scene, materials);
    }
    return materials;
  }

  /** A URL is required: same-name untextured or painted materials stay distinct. */
  private static pbrMaterialKey(material: PBRMaterial): string | null {
    const url = (material.albedoTexture as BaseTexture & { url?: string | null } | null)?.url;
    return typeof url === "string" && url.length > 0 ? `${material.name}\u0000${url}` : null;
  }

  /** Replace imported duplicate PBR slots before caching the model hierarchy. */
  private canonicalizePbrMaterials(parts: readonly Mesh[]): void {
    const canonical = AssetRegistry.canonicalPbr(this.scene);
    const duplicates = new Set<PBRMaterial>();
    const resolve = (material: Material | null): Material | null => {
      if (!(material instanceof PBRMaterial)) return material;
      const key = AssetRegistry.pbrMaterialKey(material);
      if (!key) return material;
      const existing = canonical.get(key);
      if (!existing) {
        canonical.set(key, material);
        return material;
      }
      if (existing === material) return material;
      duplicates.add(material);
      return existing;
    };
    for (const part of parts) {
      if (part.material instanceof MultiMaterial) {
        part.material.subMaterials = part.material.subMaterials.map((material) => resolve(material));
      } else {
        part.material = resolve(part.material);
      }
    }
    // glTF allocates a texture wrapper with every imported material. Once no
    // mesh references a duplicate, free both it and its private wrappers.
    for (const duplicate of duplicates) duplicate.dispose(false, true);
  }

  private applyPbrMode(material: PBRMaterial): void {
    const authored = AssetRegistry.authoredPbr(this.scene);
    let source = authored.get(material);
    if (!source) {
      source = { metallic: material.metallic ?? 1, roughness: material.roughness ?? 0.4 };
      authored.set(material, source);
    }
    if (this.hangarMaterialMode) {
      material.metallic = source.metallic;
      material.roughness = source.roughness;
    } else {
      material.metallic = Math.min(source.metallic, 0.25);
      material.roughness = Math.max(source.roughness, 0.5);
    }
  }

  private applyPbrModeToMaster(master: ModelMaster): void {
    const meshes = master instanceof Mesh ? [master] : master.getChildMeshes(false).filter((mesh): mesh is Mesh => mesh instanceof Mesh);
    for (const mesh of meshes) {
      const flat = mesh.material;
      const materials = flat instanceof MultiMaterial ? flat.subMaterials : [flat];
      for (const material of materials) if (material instanceof PBRMaterial) this.applyPbrMode(material);
    }
  }

  /**
   * Enables authored metallic/roughness only for the IBL-lit hangar visit.
   * Match scenes retain their old punctual-light fallback exactly as before.
   */
  setHangarMaterialMode(enabled: boolean): void {
    if (this.hangarMaterialMode === enabled) return;
    this.hangarMaterialMode = enabled;
    for (const master of AssetRegistry.sceneMap(AssetRegistry.modelMasters, this.scene).values()) {
      if (master) this.applyPbrModeToMaster(master);
    }
  }

  /**
   * Load (once) a content-relative GLB/GLTF hull and cache a single merged,
   * disabled master mesh for instancing. Scale/yaw from the render config are
   * baked into the vertices so instances need no per-node correction.
   * Resolves null on failure — callers fall back to the procedural recipe.
   */
  ensureModel(render: RenderRecipe): Promise<Mesh | null>;
  ensureModel(render: RenderRecipe, options: { mergeParts?: true }): Promise<Mesh | null>;
  ensureModel(render: RenderRecipe, options: { mergeParts: false }): Promise<ModelMaster | null>;
  ensureModel(render: RenderRecipe, options: EnsureModelOptions): Promise<ModelMaster | null>;
  ensureModel(authored: RenderRecipe, options: EnsureModelOptions = {}): Promise<ModelMaster | null> {
    const mergeParts = options.mergeParts !== false;
    const render = mergeParts ? this.hullModel(authored) : authored;
    const path = render.model;
    if (!path) return Promise.resolve(null);
    const key = modelKey(render, mergeParts);
    const masters = AssetRegistry.sceneMap(AssetRegistry.modelMasters, this.scene);
    const existing = masters.get(key);
    if (existing !== undefined) return Promise.resolve(existing);
    const loads = AssetRegistry.sceneMap(AssetRegistry.modelLoads, this.scene);
    const pending = loads.get(key);
    if (pending) return pending;

    const load = importModel(this.scene, path)
      .then((result) => {
        try {
          return this.finalizeModel(result.meshes, render, path, masters, loads, key, mergeParts);
        } catch (error) {
          // A failed finalize must not strand half-imported meshes in the
          // scene, and its private materials/textures must not leak — but
          // canonicalizePbrMaterials may have pointed these meshes at
          // scene-wide canonicals other loads own, which must survive.
          const canonicals = new Set<Material>(AssetRegistry.canonicalPbr(this.scene).values());
          const doomed = new Set<Material>();
          for (const m of result.meshes) {
            const material = m.material;
            if (material instanceof MultiMaterial) {
              for (const sub of material.subMaterials) if (sub && !canonicals.has(sub)) doomed.add(sub);
              doomed.add(material);
            } else if (material && !canonicals.has(material)) {
              doomed.add(material);
            }
          }
          for (const m of result.meshes) if (!m.isDisposed()) m.dispose(false, false);
          for (const material of doomed) material.dispose(true, true);
          throw error;
        }
      })
      .catch((error: unknown) => {
        const stack = error instanceof Error && error.stack ? `\n${error.stack}` : "";
        log.warn(`model load failed for "${path}": ${String(error)} — using procedural recipe${stack}`);
        masters.set(key, null);
        loads.delete(key);
        return null;
      });
    loads.set(key, load);
    return load;
  }

  /**
   * Authored collision hulls inside a GLB: any mesh whose name starts with or
   * contains a `COL_` segment (e.g. `COL_hull`, `HUM_LGT_COL_Cockpit`). They
   * carry no material and exist for physics/picking authoring, so they must
   * never be merged into the rendered hull.
   */
  private static readonly COLLIDER_MESH = /(^|_)COL_/;

  /** Orient and cache a freshly imported model as one mesh or an unmerged part hierarchy. */
  private finalizeModel(
    meshes: readonly AbstractMesh[],
    render: RenderRecipe,
    path: string,
    masters: Map<string, ModelMaster | null>,
    loads: Map<string, Promise<ModelMaster | null>>,
    key: string,
    mergeParts: boolean,
  ): ModelMaster {
    const geometric = meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
    const visual = geometric.filter((m) => !AssetRegistry.COLLIDER_MESH.test(m.name));
    const parts = visual;
    if (parts.length === 0) throw new Error("no meshes with geometry in model");
    for (const p of parts) p.computeWorldMatrix(true);
    if (!mergeParts) {
      // The glTF loader wraps every import in a `__root__` node carrying its
      // right-handed -> left-handed conversion (180 deg Y rotation + Z mirror,
      // net X flip). Blender-authored hulls are authored right-handed and need
      // it. Authored arena props do not: `tools/lunar-rift/*` writes a prop's
      // geometry, its collision block and its placement in one engine space
      // (docs/MAPS-AND-SKYBOXES.md — map content is left-handed, Y up), so
      // applying the conversion mirrors each prop about its own placement
      // origin while the placement itself stays put. Chunked terrain then tiles
      // mirrored content: craters straddling a chunk seam turn inside out and
      // the rift floor lands ~70u above the collision surface ships fly
      // against, leaving the player under the map. Bake each part relative to
      // that root so authored geometry reaches the scene unhanded.
      let loaderRoot: TransformNode | null = null;
      for (let node: Node | null = parts[0]!.parent; node; node = node.parent) {
        if (node instanceof TransformNode) loaderRoot = node;
      }
      const toAuthoredSpace = loaderRoot
        ? Matrix.Invert(loaderRoot.computeWorldMatrix(true))
        : Matrix.Identity();
      const master = new TransformNode(`master.model.${path}`, this.scene);
      for (const part of parts) {
        // glTF winding is primitive-local. Snapshot the loader's mesh-owned
        // orientation before flattening so neither bake order nor a sibling
        // that shares this material can become the orientation authority.
        // Use sideOrientation directly: Babylon's deprecated
        // overrideMaterialSideOrientation setter clears Material.sideOrientation,
        // which would mutate every primitive using that shared material.
        const loaderSideOrientation = part.sideOrientation;
        // Flatten the imported hierarchy while retaining each visual mesh as a
        // direct child. The part's authored glTF transform is baked first, so
        // independent frustum culling remains correct. Stripping the root's
        // mirror leaves a positive determinant, so Babylon no longer reverses
        // indices — and it no longer needs to: winding and geometry are mirrored
        // together or not at all, so each primitive keeps the same front face
        // relative to its own surface and the loader's side orientation below
        // stays authoritative.
        part.bakeTransformIntoVertices(part.getWorldMatrix().multiply(toAuthoredSpace));
        part.setParent(null);
        part.position.setAll(0);
        part.scaling.setAll(render.modelScale ?? 1);
        part.rotation.setAll(0);
        part.rotationQuaternion = null;
        part.rotation.y = render.modelRotationY ?? 0;
        part.bakeCurrentTransformIntoVertices();
        // bakeCurrentTransformIntoVertices() resets the local matrix but can
        // leave Babylon's cached world determinant stale until a later forced
        // recompute. Instances created in that window can inherit the removed
        // glTF root mirror: asymmetric terrain is then rendered from -x instead
        // of x (the blue spawn floor becomes an overhead plateau). Establish
        // the identity master matrix before it can seed an instance batch.
        part.computeWorldMatrix(true);
        part.sideOrientation = loaderSideOrientation;
        part.refreshBoundingInfo();
        part.parent = master;
      }
      // Imported roots and COL_* authoring meshes are never rendered at runtime.
      for (const mesh of meshes) if (!parts.includes(mesh as Mesh) && !mesh.isDisposed()) mesh.dispose(false, false);
      // Canonicalize only once nothing above can throw: a failed finalize must
      // never leave scene-wide canonicals referenced by half-imported meshes.
      this.canonicalizePbrMaterials(parts);
      this.applyPbrModeToMaster(master);
      for (const part of parts) applyThrustGlowToMesh(part, render.emissiveGlow);
      master.setEnabled(false);
      AssetRegistry.modelRenderMeta.set(master, render);
      masters.set(key, master);
      loads.delete(key);
      return master;
    }
    let merged: Mesh;
    if (parts.length === 1) {
      // Bake the full world matrix (includes the glTF root's RH→LH flip)
      // so detaching from __root__ can't mirror or re-orient the hull.
      merged = parts[0]!;
      merged.bakeTransformIntoVertices(merged.getWorldMatrix());
    } else {
      const m = Mesh.MergeMeshes(parts, true, true, undefined, false, true);
      if (!m) throw new Error("mesh merge failed");
      merged = m;
    }
    // Detach BEFORE dropping the glTF __root__: MergeMeshes parents the
    // result under it, and a recursive root dispose would take the merged
    // mesh with it.
    merged.setParent(null);
    for (const m of meshes) if (m !== merged && !m.isDisposed()) m.dispose(false, false);
    merged.position.setAll(0);
    merged.scaling.setAll(render.modelScale ?? 1);
    merged.rotation.setAll(0);
    merged.rotationQuaternion = null;
    merged.rotation.y = render.modelRotationY ?? 0;
    merged.bakeCurrentTransformIntoVertices();
    // The single-part path above bakes via bakeTransformIntoVertices, which
    // does NOT refresh bounding info — instances would inherit the raw import
    // bounds and get frustum-culled while partly on screen.
    merged.refreshBoundingInfo();
    // Canonicalize only once nothing above can throw: a failed finalize must
    // never leave scene-wide canonicals referenced by half-imported meshes.
    this.canonicalizePbrMaterials([merged]);
    // Match scenes intentionally have no IBL, so retain their old safe PBR
    // fallback. Hangar switches this registry to authored values while its
    // scoped procedural environment is active.
    this.applyPbrModeToMaster(merged);
    applyThrustGlowToMesh(merged, render.emissiveGlow);
    merged.name = `master.model.${path}`;
    merged.setEnabled(false);
    AssetRegistry.modelRenderMeta.set(merged, render);
    masters.set(key, merged);
    loads.delete(key);
    return merged;
  }

  /**
   * Load (once) the separate components a hull breaks into. A failed load is
   * logged and leaves the hull on the generic shards; it never rejects.
   */
  ensureBreakup(render: RenderRecipe): Promise<void> {
    const breakup = render.breakup;
    if (!breakup) return Promise.resolve();
    const key = breakupKey(render);
    const sets = AssetRegistry.sceneMap(AssetRegistry.breakupSets, this.scene);
    if (sets.has(key)) return Promise.resolve();
    const loads = AssetRegistry.sceneMap(AssetRegistry.breakupLoads, this.scene);
    const pending = loads.get(key);
    if (pending) return pending;
    const load = importModel(this.scene, breakup.model)
      .then((result) => {
        const offsets = new Map(breakup.parts.map((part) => [part.name, part.offset]));
        const scale = Matrix.Scaling(render.modelScale ?? 1, render.modelScale ?? 1, render.modelScale ?? 1).multiply(
          Matrix.RotationY(render.modelRotationY ?? 0),
        );
        const placeholders = new Set<Material>();
        const parts: BreakupPart[] = [];
        const kept = new Set<AbstractMesh>();
        for (const mesh of result.meshes) {
          if (!(mesh instanceof Mesh) || mesh.getTotalVertices() === 0) continue;
          const offset = offsets.get(mesh.name);
          if (mesh.material) placeholders.add(mesh.material);
          if (!offset) {
            log.warn(`"${breakup.model}" has a part "${mesh.name}" its ship config does not list; skipped`);
            continue;
          }
          const materialName = mesh.material?.name ?? "";
          // Same bake as the hull (loader handedness flip, then scale and yaw),
          // so the parts land exactly on the ship they came from.
          mesh.bakeTransformIntoVertices(mesh.computeWorldMatrix(true).multiply(scale));
          mesh.setParent(null);
          mesh.position.setAll(0);
          mesh.scaling.setAll(1);
          mesh.rotationQuaternion = null;
          mesh.rotation.setAll(0);
          mesh.refreshBoundingInfo();
          const box = mesh.getBoundingInfo().boundingBox;
          const home = box.minimum.add(box.maximum).scaleInPlace(0.5);
          const radius = box.maximum.subtract(box.minimum).length() / 2;
          mesh.bakeTransformIntoVertices(Matrix.Translation(-home.x, -home.y, -home.z));
          mesh.refreshBoundingInfo();
          mesh.material = null;
          mesh.isPickable = false;
          mesh.setEnabled(false);
          kept.add(mesh);
          parts.push({ name: mesh.name, materialName, mesh, home, offset: Vector3.FromArray(offset), radius });
        }
        for (const mesh of result.meshes) if (!kept.has(mesh) && !mesh.isDisposed()) mesh.dispose(true, false);
        for (const material of placeholders) material.dispose();
        sets.set(key, parts);
      })
      .catch((error: unknown) => {
        log.warn(`breakup model load failed for "${breakup.model}": ${String(error)} — using generic shards`);
      })
      .finally(() => loads.delete(key));
    loads.set(key, load);
    return load;
  }

  /** The hull's components if {@link ensureBreakup} has loaded them. */
  breakupParts(render: RenderRecipe): readonly BreakupPart[] | null {
    if (!render.breakup) return null;
    const parts = AssetRegistry.sceneMap(AssetRegistry.breakupSets, this.scene).get(breakupKey(render));
    return parts && parts.length > 0 ? parts : null;
  }

  /**
   * Attach authored GLB LODs to every visual part of a model master. LOD meshes
   * are clones of separately cached masters, so using an LOD does not consume or
   * reparent the cache entry. No implicit null/cull level is added: authored
   * terrain therefore never disappears at distance.
   */
  async applyModelLods(
    master: ModelMaster,
    lods: readonly { model: string; distance: number }[],
    distScale = 1,
  ): Promise<void> {
    const baseParts = modelParts(master);
    for (const part of baseParts) this.clearAuthoredLods(part);
    const mergeParts = master instanceof Mesh;
    const sourceRender = AssetRegistry.modelRenderMeta.get(master);
    // On a device that skips the heavy levels the master already is one of these.
    if (AssetRegistry.skippedLevels.get(this.scene)) {
      lods = lods.slice(lods.findIndex((lod) => lod.model === sourceRender?.model) + 1);
    }
    if (lods.length === 0 || baseParts.length === 0) return;

    for (let levelIndex = 0; levelIndex < lods.length; levelIndex++) {
      const lod = lods[levelIndex]!;
      const lodMaster = await this.ensureModel(
        {
          recipe: "model.static",
          model: lod.model,
          modelScale: sourceRender?.modelScale,
          modelRotationY: sourceRender?.modelRotationY,
          emissiveGlow: sourceRender?.emissiveGlow,
        },
        { mergeParts },
      );
      if (!lodMaster) continue;
      const lodParts = modelParts(lodMaster);
      for (let partIndex = 0; partIndex < Math.min(baseParts.length, lodParts.length); partIndex++) {
        const base = baseParts[partIndex]!;
        const source = lodParts[partIndex]!;
        const variant = source.clone(`${source.name}.lod.${levelIndex}.${partIndex}`, null, true);
        if (!variant) continue;
        // Imported no-merge sources live under their disabled cache root. Keep
        // a substitute out of that hierarchy before enabling it; otherwise an
        // inherited disabled state makes Babylon skip the LOD batch.
        variant.setParent(null);
        // Babylon renders an LOD substitute through the source instance's
        // batch. The substitute must therefore be enabled, but must not be a
        // scene candidate itself: otherwise this cached master draws at the
        // origin. This is the same enabled-but-hidden arrangement the
        // asteroid stand-ins rely on once addLODLevel marks them
        // `onlyForInstances` during LOD activation.
        // Do not change this to false: Babylon selects this mesh to render an
        // instance at range, including for unmerged terrain-prop hierarchies.
        variant.setEnabled(true);
        variant.isVisible = false;
        // The clone shares the LOD master's (already wired) materials but not
        // its instanced-buffer storage — instances at range render through it.
        applyThrustGlowToMesh(variant, sourceRender?.emissiveGlow);
        base.addLODLevel(lod.distance * distScale, variant);
        const tracked = this.authoredLodMeshes.get(base) ?? [];
        tracked.push(variant);
        this.authoredLodMeshes.set(base, tracked);
      }
    }
  }

  private clearAuthoredLods(master: Mesh): void {
    const levels = this.authoredLodMeshes.get(master);
    if (!levels) return;
    for (const level of levels) {
      master.removeLODLevel(level);
      level.dispose(false, false);
    }
    this.authoredLodMeshes.delete(master);
  }

  /**
   * Master mesh for a ship render config: the GLB model when configured AND
   * already loaded (match launch or the hangar queue calls {@link ensureModel}
   * first), otherwise the procedural recipe.
   */
  getShipMaster(render: RenderRecipe): Mesh {
    const master = this.loadedModel(render);
    if (master) return master;
    return this.getMesh(render.recipe, render.palette ?? {});
  }

  /**
   * Re-wire the emissive-light slot on an already-loaded hull master after the
   * F10 ship tool edits `render.emissiveGlow` — the master's cache key ignores
   * the glow block, so the existing master (and its authored LOD substitutes)
   * must be updated in place.
   */
  applyEmissiveGlow(render: RenderRecipe): void {
    const master = this.loadedModel(render);
    if (!master) return;
    applyThrustGlowToMesh(master, render.emissiveGlow);
    for (const level of master.getLODLevels()) {
      if (level.mesh instanceof Mesh) applyThrustGlowToMesh(level.mesh, render.emissiveGlow);
    }
  }

  /** Material slot names of an already-loaded hull master (F10 emissive-light dropdown). */
  materialSlotNames(render: RenderRecipe): string[] {
    const master = this.loadedModel(render);
    if (!master) return [];
    const flat = master.material;
    const slots = flat instanceof MultiMaterial ? flat.subMaterials : [flat];
    return slots.filter((slot): slot is Material => slot !== null).map((slot) => slot.name);
  }

  /**
   * Master mesh for a fitted/editor module. Authored render blocks use the same
   * GLB-first rule as ships; older modules resolve to their family placeholder.
   */
  getModuleMaster(module: Pick<ModuleConfig, "family" | "render">, fallbackPalette: Palette = {}): Mesh {
    const render = moduleRenderRecipe(module, fallbackPalette);
    const master = this.loadedModel(render);
    if (master) return master;
    return this.getMesh(render.recipe, render.palette ?? fallbackPalette);
  }

  /**
   * Master mesh for an asteroid render config, on the same "model when loaded,
   * procedural otherwise" rule as {@link getShipMaster} — kick the load off
   * early via {@link ensureModel} (see `core/assetPreload`) so a match never
   * starts on the fallback. The active quality tier can opt out of models
   * entirely (`asteroids.proceduralOnly`).
   *
   * A model master picks up the same LOD ladder the procedural masters get,
   * with the config's fallback recipe supplying the palette-matched
   * medium/low stand-ins — see {@link applyAsteroidLod}.
   */
  getAsteroidMaster(render: RenderRecipe): AsteroidMaster {
    const model = this.asteroidLod?.proceduralOnly === true ? null : this.loadedModel(render);
    if (model) {
      const unitRadius = render.modelScale ?? 1;
      const key = `model::${modelKey(render)}`;
      if (!this.modelLodTargets.has(key)) {
        const target: ModelLodTarget = {
          master: model,
          recipeId: render.recipe,
          palette: render.palette ?? {},
          unitRadius,
        };
        this.modelLodTargets.set(key, target);
        this.applyAsteroidLod(key, target.recipeId, target.palette, model, unitRadius, false);
      }
      return { mesh: model, radiusScale: 1 / unitRadius };
    }
    return { mesh: this.getMesh(render.recipe, render.palette ?? {}), radiusScale: 1 };
  }

  /**
   * Warm the rock scans named by a set of `textureSet` ids, resolving once every
   * image has decoded.
   *
   * The registry owns the Scene these textures are cached against and the base
   * URL {@link buildRockMaterial} resolves them from, so the preloader asks for
   * them here rather than being handed a Scene it has no other use for.
   */
  ensureRockSurfaces(textureSets: Iterable<string>): Promise<void> {
    return preloadRockTextures(this.scene, import.meta.env.BASE_URL, textureSets);
  }

  /**
   * Master mesh for an asteroid that authors a `shape` — the ONLY path a shipped
   * rock takes. The mesh is tessellated from the same radial field the sim
   * collides against (`shared/src/collision/rockShape.ts`), so a shot that the
   * sim says missed visibly misses, and one it says hit lands on rock.
   *
   * Returns `null` for a config with no shape; callers fall back to
   * {@link getAsteroidMaster}'s model/recipe rule.
   */
  getShapedAsteroidMaster(config: AsteroidConfig): AsteroidMaster | null {
    const shape = config.shape;
    if (!shape) return null;
    // Keyed by config id: one shape per config, and the palette/surface are part
    // of that config, so nothing else can vary behind the same key.
    const key = `shape::${config.id}`;
    const cached = this.cache.get(key);
    if (cached) return { mesh: cached, radiusScale: 1 };

    const mesh = this.buildShapeMesh(config, config.render.detail ?? DEFAULT_ROCK_DETAIL, "");
    this.cache.set(key, mesh);
    this.shapeLodTargets.set(key, config);
    this.applyShapeLod(key, config, mesh);
    return { mesh, radiusScale: 1 };
  }

  /** One tessellation of a config's shape, with its material attached. */
  private buildShapeMesh(config: AsteroidConfig, subdivisions: number, suffix: string): Mesh {
    const surface = config.render.surface;
    const name = `master.rock.${config.id}${suffix}`;
    const mesh = buildRockGeometry(
      this.scene,
      name,
      config.shape!,
      subdivisions,
      // Local coordinates are in units of the nominal radius, so this converts
      // one tile of texture into a real number of metres on the finished rock.
      surface ? config.radius / surface.tileMeters : 1,
    );
    mesh.material = surface
      ? buildRockMaterial(this.scene, `mat.rock.${config.id}`, surface, config.render.palette ?? {}, import.meta.env.BASE_URL)
      : this.flatRockMaterial(config);
    return mesh;
  }

  /** Palette-only fallback for a shaped rock that authors no PBR surface. */
  private flatRockMaterial(config: AsteroidConfig): StandardMaterial {
    const palette = config.render.palette ?? {};
    const material = new StandardMaterial(`mat.rock.${config.id}.flat`, this.scene);
    material.diffuseColor = colorFromHex(palette["primary"], new Color3(0.35, 0.32, 0.29));
    material.emissiveColor = colorFromHex(palette["accent"], new Color3(0.49, 0.45, 0.4)).scale(0.05);
    material.specularColor = Color3.Black();
    return material;
  }

  /**
   * LOD for a shaped rock: the SAME body at fewer subdivisions, sharing the
   * master's material. Unlike the old icosphere stand-ins this cannot change the
   * silhouette's identity — a splinter stays a splinter at range instead of
   * popping into a ball — and unlike a GLB's LOD it needs no second material,
   * because box-projected UVs are generated identically at any detail.
   */
  private applyShapeLod(key: string, config: AsteroidConfig, master: Mesh): void {
    const lod = this.asteroidLod;
    if (!lod) return;
    const detail = config.render.detail ?? DEFAULT_ROCK_DETAIL;
    // Same perceptual rule the model masters use: the tier's distances are
    // authored for a radius-4 rock, so a colossal holds its detail proportionally
    // further out and both swap at about the same on-screen size.
    const distScale = config.radius / LOD_REFERENCE_RADIUS;
    const levels: Mesh[] = [];
    const built = new Set<number>();
    const addLevel = (distance: number, subdivisions: number, suffix: string): void => {
      // A rock already near the floor of the detail range has no second stand-in
      // to give: skip rather than hang a duplicate of the first one.
      if (distance <= 0 || subdivisions >= detail || built.has(subdivisions)) return;
      built.add(subdivisions);
      const variant = this.buildShapeMesh(config, subdivisions, `.lod-${suffix}`);
      variant.material?.dispose();
      variant.material = master.material;
      master.addLODLevel(distance, variant);
      levels.push(variant);
    };
    addLevel(lod.lodMediumDistance * distScale, Math.max(1, detail - 1), "med");
    addLevel(lod.lodLowDistance * distScale, Math.max(1, detail - 2), "low");
    if (lod.lodCullDistance > 0) master.addLODLevel(lod.lodCullDistance * distScale, null);
    this.lodMeshes.set(key, levels);
  }

  /** The already-loaded GLB master for a render config, if it has one and it landed. */
  private loadedModel(render: RenderRecipe): Mesh | null {
    if (!render.model) return null;
    const masters = AssetRegistry.sceneMap(AssetRegistry.modelMasters, this.scene);
    // This device's level first. After a quality change another one may be all
    // that has loaded, and any real hull beats the procedural stand-in.
    const wanted = this.hullModel(render).model;
    for (const model of [wanted, render.model, ...(render.lods ?? []).map((lod) => lod.model)]) {
      const master = masters.get(modelKey({ ...render, model }, true));
      if (master instanceof Mesh) return master;
    }
    return null;
  }

  /** Returns the cached master mesh for a recipe+palette, building it on first use. */
  getMesh(recipeId: string, palette: Palette = {}): Mesh {
    const key = `${recipeId}::${paletteKey(palette)}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const builder = RECIPES[recipeId] ?? moduleFamilyRecipe(recipeId);
    if (!builder) {
      log.warn(`unknown render recipe "${recipeId}", falling back to a placeholder box`);
      const fallback = MeshBuilder.CreateBox(`master.placeholder.${recipeId}`, { size: 1 }, this.scene);
      fallback.setEnabled(false);
      this.cache.set(key, fallback);
      return fallback;
    }

    const mesh = builder(this.scene, palette);
    this.cache.set(key, mesh);
    this.applyAsteroidLod(key, recipeId, palette, mesh);
    return mesh;
  }

  /**
   * Set (or clear) the asteroid LOD distances. Applies to masters already built
   * and to any built later, so a quality-tier switch mid-session takes effect
   * without recreating the registry. `null` removes every LOD level.
   */
  setAsteroidLod(lod: AsteroidLod | null): void {
    this.asteroidLod = lod;
    for (const [key, master] of this.cache) {
      const recipeId = key.slice(0, key.indexOf("::"));
      this.clearLod(key, master);
      const shaped = this.shapeLodTargets.get(key);
      if (shaped) this.applyShapeLod(key, shaped, master);
      else this.applyAsteroidLod(key, recipeId, paletteFromKey(key), master);
    }
    for (const [key, target] of this.modelLodTargets) {
      this.clearLod(key, target.master);
      this.applyAsteroidLod(key, target.recipeId, target.palette, target.master, target.unitRadius, false);
    }
  }

  /**
   * `addLODLevel` on an asteroid master: a mid-detail icosphere, a low-detail
   * one, then (optionally) `null` to stop drawing entirely past the cull
   * distance. `InstancedMesh.getLOD` defers to its source mesh, so every
   * asteroid instance picks up these levels for free.
   *
   * This is also the whole LOD story for MODEL asteroids (§10 5.6): the GLB is
   * the near master and the config's fallback rock recipe — same palette —
   * supplies the medium/low stand-ins, so a 7.7k-tri rock collapses to a
   * ~80-tri icosphere at `lodMediumDistance` and stops drawing at
   * `lodCullDistance`. Two things differ from the procedural case, both passed
   * in rather than sniffed: `unitRadius` bakes the master's `modelScale` into
   * the stand-in so one instance scaling fits both, and `shareMasterMaterial`
   * is false because the model's PBR material is textured against the GLB's own
   * UVs and would map as noise onto an icosphere.
   */
  private applyAsteroidLod(
    key: string,
    recipeId: string,
    palette: Palette,
    master: Mesh,
    unitRadius = 1,
    shareMasterMaterial = true,
  ): void {
    const lod = this.asteroidLod;
    const rock = ROCK_RECIPES[recipeId];
    if (!lod || !rock) return;

    // Perceptually uniform swaps: the tier's distances are authored for a
    // radius-4 rock, and a model master (whose baked radius IS its modelScale)
    // scales them proportionally — a radius-8 hazard holds its GLB twice as
    // far out as a radius-3.5 pebble, so both swap at about the same on-screen
    // size instead of the big rocks popping while still tens of pixels wide.
    // Procedural masters are unit-radius with per-INSTANCE scaling, so their
    // size is unknown here and they keep the authored distances.
    const distScale = unitRadius === 1 ? 1 : unitRadius / LOD_REFERENCE_RADIUS;

    const levels: Mesh[] = [];
    // Both stand-ins run on ONE material: the master's when it is a procedural
    // rock, otherwise the palette material the first stand-in built. Either way
    // an LOD swap cannot change the look, and no level adds a material.
    let standIn: Material | null = shareMasterMaterial ? master.material : null;
    const addLevel = (distance: number, subs: number, suffix: string): void => {
      if (distance <= 0) return;
      const variant = buildRockRecipe(this.scene, palette, recipeId, subs);
      variant.name = `master.${recipeId}.lod-${suffix}`;
      if (standIn) {
        variant.material?.dispose();
        variant.material = standIn;
      } else {
        standIn = variant.material;
      }
      if (unitRadius !== 1) {
        // The stand-in is unit-radius; the model master has its modelScale
        // baked in. Bake the same factor here so both answer to one scaling.
        variant.scaling.setAll(unitRadius);
        variant.bakeCurrentTransformIntoVertices();
      }
      master.addLODLevel(distance, variant);
      levels.push(variant);
    };
    addLevel(lod.lodMediumDistance * distScale, rock.lodMedium, "med");
    addLevel(lod.lodLowDistance * distScale, rock.lodLow, "low");
    if (lod.lodCullDistance > 0) master.addLODLevel(lod.lodCullDistance * distScale, null);
    this.lodMeshes.set(key, levels);
  }

  private clearLod(key: string, master: Mesh): void {
    const levels = this.lodMeshes.get(key);
    if (!levels) return;
    // Stand-ins for a MODEL master own the one palette material they share; ones
    // for a procedural master borrow the master's and must not dispose it.
    const owned = new Set<Material>();
    for (const level of levels) {
      master.removeLODLevel(level);
      if (level.material && level.material !== master.material) owned.add(level.material);
      level.dispose();
    }
    for (const material of owned) material.dispose();
    // The cull level has no mesh of its own; `removeLODLevel(null)` matches it.
    // Without this a tier switch would stack a second cull level on the master.
    master.removeLODLevel(null);
    this.lodMeshes.delete(key);
  }

  /** Disposes every cached master mesh, its LOD variants, and its material. */
  dispose(): void {
    for (const master of [...this.authoredLodMeshes.keys()]) this.clearAuthoredLods(master);
    // Model masters are shared per-scene and outlive this registry — detach the
    // LOD levels we hung on them before dropping the variant meshes.
    for (const [key, target] of this.modelLodTargets) this.clearLod(key, target.master);
    this.modelLodTargets.clear();
    this.shapeLodTargets.clear();
    for (const levels of this.lodMeshes.values()) for (const level of levels) level.dispose();
    this.lodMeshes.clear();
    for (const mesh of this.cache.values()) {
      mesh.material?.dispose();
      mesh.dispose();
    }
    this.cache.clear();
  }
}

/** Inverse of {@link paletteKey} for the `recipe::k=v|k=v` cache-key format. */
function paletteFromKey(key: string): Palette {
  const encoded = key.slice(key.indexOf("::") + 2);
  if (encoded === "") return {};
  const palette: Record<string, string> = {};
  for (const pair of encoded.split("|")) {
    const eq = pair.indexOf("=");
    if (eq > 0) palette[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return palette;
}

/** Stable direct visual-part order for merged and unmerged cached masters. */
function modelParts(master: ModelMaster): Mesh[] {
  return master instanceof Mesh
    ? [master]
    : master.getChildMeshes(true).filter((mesh): mesh is Mesh => mesh instanceof Mesh);
}
