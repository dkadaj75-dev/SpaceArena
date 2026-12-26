import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Color3,
  Color4,
  DirectionalLight,
  FreeCamera,
  GlowLayer,
  HemisphericLight,
  Mesh,
  MeshBuilder,
  NullEngine,
  NullEngineOptions,
  PBRMaterial,
  RawTexture,
  Scene,
  SceneLoader,
  ShaderMaterial,
  StandardMaterial,
  Vector3,
  VertexBuffer,
  VertexData,
  type ISceneLoaderAsyncResult,
} from "@babylonjs/core";
import {
  ConfigService,
  EventBus,
  type ConfigEvents,
} from "@space-arena/shared";
import { BOUNDARY_FRAGMENT, SceneBuilder, type SceneQuality } from "./SceneBuilder.js";
import { BOUNDARY_SHIELD_FLAT_MAX_OPACITY } from "./boundaryProximity.js";

const ARENA = {
  id: "arena.test",
  type: "arena",
  version: 1,
  name: "Test Arena",
  bounds: { shape: "sphere", radius: 90 },
  asteroidPlacements: [],
  spawnPoints: [
    { id: "sp-a", team: 0, position: { x: -20, z: 0 }, heading: 0 },
    { id: "sp-b", team: 1, position: { x: 20, z: 0 }, heading: 3.14 },
  ],
  lighting: { ambientColor: "#1a2233", ambientIntensity: 0.4, directionalIntensity: 0.9 },
  render: {
    skybox: { texture: "skyboxes/test.webp", intensity: 0.8, tint: "#ffffff" },
    boundaryShield: {
      baseOpacity: 1,
      glowStartDistance: 30,
      redTransitionDistance: 10,
      warnDistance: 20,
      blueColor: "#39bfff",
      redColor: "#ff405c",
      hexDensity: 30,
      hexLineWidth: 0.012,
      warningNotification: "notification.boundary-warning",
    },
  },
} satisfies Record<string, unknown>;

function quality(overrides: Partial<SceneQuality> = {}): SceneQuality {
  return {
    glow: { enabled: true, intensity: 0.5 },
    // Zero starfield points: the PointsCloudSystem builds its mesh
    // asynchronously and would land after a test finishes.
    scene: {
      skyboxEnabled: true,
      boundaryShieldShader: true,
      starfieldPoints: 0,
      spawnMarkers: true,
    },
    render: { hardwareScalingMultiplier: 1, maxDevicePixelRatio: 2, freezeStatics: true },
    ...overrides,
  };
}

/** The boundary notification `ARENA.render.boundaryShield` references. */
const BOUNDARY_NOTIFICATION = {
  id: "notification.boundary-warning",
  type: "notification",
  version: 1,
  text: "Boundary",
  style: "critical",
  durationMs: 1000,
} satisfies Record<string, unknown>;

/** Every static arena mesh except the skybox, whose world matrix deliberately stays live. */
function freezableMeshes(scene: Scene): Mesh[] {
  return scene.meshes.filter((m): m is Mesh => m.name !== "skybox" && "isWorldMatrixFrozen" in m);
}

describe("SceneBuilder static freezing (§10 5.6)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let configs: ConfigService;
  let bus: EventBus<ConfigEvents>;

  beforeEach(async () => {
    engine = new NullEngine();
    scene = new Scene(engine);
    bus = new EventBus<ConfigEvents>();
    configs = new ConfigService(() => Promise.resolve(null), bus);
    expect(configs.replace(BOUNDARY_NOTIFICATION).ok).toBe(true);
    expect(configs.replace(ARENA).ok).toBe(true);
    await Promise.resolve();
  });

  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("freezes world matrices and materials once the arena is built", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    expect(builder.staticsFrozen).toBe(true);
    const meshes = freezableMeshes(scene);
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) expect(mesh.isWorldMatrixFrozen).toBe(true);
    for (const mesh of meshes) {
      if (mesh.material && mesh.name !== "boundsShell") expect(mesh.material.isFrozen).toBe(true);
    }

    builder.dispose();
  });

  it("never freezes the skybox — infiniteDistance re-derives it from the camera", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const skybox = scene.getMeshByName("skybox");
    expect(skybox).not.toBeNull();
    expect(skybox!.isWorldMatrixFrozen).toBe(false);

    builder.dispose();
  });

  it("freezes the skybox material only after a texture-ready render", async () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const skybox = scene.getMeshByName("skybox")!;
    const material = skybox.material as StandardMaterial;
    expect(builder.staticsFrozen).toBe(true);
    expect(material.isFrozen).toBe(false);

    // NullEngine completes its synthetic Texture on a later task, reproducing
    // the phone ordering: freezeStatics has run before the onLoad callback.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // emissiveColor stays BLACK even after load — the standard shader ADDS the
    // emissive texture to emissiveColor, so any non-black value is a flat wash
    // over the panorama. Intensity rides the texture's `level` instead.
    expect(material.emissiveColor.r).toBe(0);
    expect(material.emissiveTexture?.level).toBeCloseTo(0.8);
    expect(material.isFrozen).toBe(false);

    scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
    // Production freezes via its own forceCompilationAsync().then chain — give
    // the promise a few macrotask turns to land rather than compiling here.
    for (let i = 0; i < 20 && !material.isFrozen; i++) {
      scene.render();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(scene.getActiveMeshes().data).toContain(skybox);
    expect(material.isFrozen).toBe(true);
    expect(skybox.isWorldMatrixFrozen).toBe(false);

    builder.setVisible(false);
    expect(material.isFrozen).toBe(false);
    builder.setVisible(true);
    expect(material.isFrozen).toBe(true);

    builder.dispose();
  });

  it("wires the arena panorama through the /content path", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const material = scene.getMeshByName("skybox")!.material as StandardMaterial;
    expect(material.emissiveTexture?.name).toBe("/content/skyboxes/test.webp");
    // BLACK permanently: the standard shader ADDS the emissive texture to
    // emissiveColor (never multiplies), so a non-black color is a flat wash on
    // top of the sky. Intensity is the texture's `level`; the tint hue is an
    // emissive Fresnel with equal left/right colors — the shader's one
    // multiplicative hook on the emissive result.
    expect(material.emissiveColor.r).toBe(0);
    expect(material.emissiveColor.g).toBe(0);
    expect(material.emissiveColor.b).toBe(0);
    expect(material.emissiveTexture?.level).toBeCloseTo(0.8);
    expect(material.emissiveFresnelParameters?.leftColor.r).toBeCloseTo(1);
    expect(material.emissiveFresnelParameters?.rightColor.r).toBeCloseTo(1);
    expect(material.disableDepthWrite).toBe(true);
    expect(material.emissiveTexture?.isBlocking).toBe(false);
    builder.dispose();
  });

  it("leaves statics unfrozen when the tier says not to", () => {
    const builder = new SceneBuilder(
      scene,
      configs,
      bus,
      quality({
        render: { hardwareScalingMultiplier: 1, maxDevicePixelRatio: 2, freezeStatics: false },
      }),
    );
    builder.buildArena("arena.test");

    expect(builder.staticsFrozen).toBe(false);
    for (const mesh of freezableMeshes(scene)) expect(mesh.isWorldMatrixFrozen).toBe(false);

    builder.dispose();
  });

  it("thaws on hide and re-freezes on show — the editor's arenaRoot toggle", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    const meshes = freezableMeshes(scene);

    // The dev editor hides the arena and stages its own lit content. A frozen
    // material would never recompile for the new light set, so hiding thaws.
    builder.setVisible(false);
    expect(builder.staticsFrozen).toBe(false);
    for (const mesh of meshes) expect(mesh.isWorldMatrixFrozen).toBe(false);
    for (const mesh of meshes) if (mesh.material) expect(mesh.material.isFrozen).toBe(false);
    expect(scene.getTransformNodeByName("arenaRoot")!.isEnabled()).toBe(false);

    builder.setVisible(true);
    expect(builder.staticsFrozen).toBe(true);
    for (const mesh of meshes) expect(mesh.isWorldMatrixFrozen).toBe(true);
    expect(scene.getTransformNodeByName("arenaRoot")!.isEnabled()).toBe(true);

    builder.dispose();
  });

  it("re-freezes a rebuilt arena and keeps the latched visibility", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    builder.setVisible(false);

    // Arena hot-reload while the editor has it hidden.
    expect(configs.replace({ ...ARENA, version: 2 }).ok).toBe(true);
    expect(builder.staticsFrozen).toBe(false);
    expect(scene.getTransformNodeByName("arenaRoot")!.isEnabled()).toBe(false);

    builder.setVisible(true);
    expect(builder.staticsFrozen).toBe(true);
    for (const mesh of freezableMeshes(scene)) expect(mesh.isWorldMatrixFrozen).toBe(true);

    builder.dispose();
  });

  it("takes its LIGHTS down with it, so a hidden arena cannot light the menu", () => {
    // Owner bug 2026-08-21: after a CTF match the main menu (and the Hangar)
    // still showed the rift. `endMatch` now hides the arena, and hiding has to
    // mean the whole rig — a still-lit key light would keep grading the menu's
    // own diorama even with every arena mesh disabled.
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    const hemi = scene.getLightByName("arenaHemiLight")!;
    const dir = scene.getLightByName("arenaDirLight")!;
    expect(hemi.isEnabled()).toBe(true);
    expect(dir.isEnabled()).toBe(true);

    builder.setVisible(false);
    expect(hemi.isEnabled()).toBe(false);
    expect(dir.isEnabled()).toBe(false);

    builder.dispose();
  });

  it("comes back whole for the NEXT match, on the same arena or a different one", () => {
    // The rematch path: `endMatch` hides, then `setArena` shows and (only if the
    // id moved) rebuilds. Both orders have to land on a fully staged arena, or
    // the second match of a session plays in the dark.
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    builder.setVisible(false);

    // (a) rematch on the SAME arena — no rebuild, just re-staged.
    builder.setVisible(true);
    expect(scene.getTransformNodeByName("arenaRoot")!.isEnabled()).toBe(true);
    expect(scene.getLightByName("arenaDirLight")!.isEnabled()).toBe(true);
    expect(builder.staticsFrozen).toBe(true);

    // (b) next match on a DIFFERENT arena, staged before the rebuild exactly as
    // `setArena` does it. The fresh root must inherit the shown state.
    builder.setVisible(false);
    builder.setVisible(true);
    builder.buildArena("arena.test");
    expect(scene.getTransformNodeByName("arenaRoot")!.isEnabled()).toBe(true);
    expect(scene.getLightByName("arenaDirLight")!.isEnabled()).toBe(true);
    expect(builder.staticsFrozen).toBe(true);
    for (const mesh of freezableMeshes(scene)) expect(mesh.isWorldMatrixFrozen).toBe(true);

    // No double-dispose breakage from the hide/show/rebuild cycle.
    expect(() => builder.dispose()).not.toThrow();
  });

  it("drops the glow layer entirely on a tier that disables it", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    expect(scene.effectLayers.length).toBe(1);

    builder.setQuality(quality({ glow: { enabled: false, intensity: 0 } }));
    expect(scene.effectLayers.length).toBe(0);

    builder.setQuality(quality({ glow: { enabled: true, intensity: 0.2 } }));
    expect(scene.effectLayers.length).toBe(1);

    builder.dispose();
  });

  it("uses High's cheaper quarter-resolution glow target", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality({ glow: { enabled: true, intensity: 0.5, textureRatio: 0.25 } }));
    builder.buildArena("arena.test");
    const size = (scene.effectLayers[0] as GlowLayer).mainTexture.getSize();
    expect(size.width).toBe(Math.round(engine.getRenderWidth() * 0.25));
    builder.dispose();
  });

  it("keeps Babylon's default glow target ratio when a tier authors only blurKernelSize (ultra)", () => {
    const builder = new SceneBuilder(
      scene,
      configs,
      bus,
      quality({ glow: { enabled: true, intensity: 0.7, blurKernelSize: 48 } }),
    );
    builder.buildArena("arena.test");
    const layer = scene.effectLayers[0] as GlowLayer;
    // Passing `mainTextureRatio: undefined` used to override the 0.5 default in
    // Babylon's option spread, sizing the RTT to NaN → a degenerate target that
    // raised GL_INVALID_FRAMEBUFFER_OPERATION on every glow draw.
    const size = layer.mainTexture.getSize();
    expect(size.width).toBe(engine.getRenderWidth() * 0.5);
    expect(size.height).toBe(engine.getRenderHeight() * 0.5);
    expect(layer.isEnabled).toBe(true);
    builder.dispose();
  });

  it("rebuilds the glow layer when a tier swap changes its baked target knobs", () => {
    const builder = new SceneBuilder(
      scene,
      configs,
      bus,
      quality({ glow: { enabled: true, intensity: 0.7, blurKernelSize: 48 } }),
    );
    builder.buildArena("arena.test");
    const ultraLayer = scene.effectLayers[0] as GlowLayer;

    // Intensity is a cheap in-place knob: same layer.
    builder.setQuality(quality({ glow: { enabled: true, intensity: 0.3, blurKernelSize: 48 } }));
    expect(scene.effectLayers[0]).toBe(ultraLayer);
    expect(ultraLayer.intensity).toBe(0.3);

    // The ultra→high auto-demote changes kernel and ratio, which are baked into
    // the layer's render targets at construction — the layer must be rebuilt.
    builder.setQuality(
      quality({ glow: { enabled: true, intensity: 0.5, blurKernelSize: 32, textureRatio: 0.25 } }),
    );
    const highLayer = scene.effectLayers[0] as GlowLayer;
    expect(highLayer).not.toBe(ultraLayer);
    expect(highLayer.mainTexture.getSize().width).toBe(engine.getRenderWidth() * 0.25);
    expect(highLayer.hasMesh(scene.getMeshByName("skybox")!)).toBe(false);
    builder.dispose();
  });

  it("skips the glow pass while the target is degenerate and rebuilds on resize", () => {
    // The real-world shape of the 0×0 case: the layer is created while the
    // canvas has no layout size yet, so the RTT allocates at 0×0 and every draw
    // into it raises GL_INVALID_FRAMEBUFFER_OPERATION. NullEngine reads its
    // render size off the options bag it keeps by reference, so mutating it and
    // notifying onResizeObservable is an honest engine resize.
    const options = new NullEngineOptions();
    options.renderWidth = 0;
    options.renderHeight = 0;
    const zeroEngine = new NullEngine(options);
    const zeroScene = new Scene(zeroEngine);
    const builder = new SceneBuilder(zeroScene, configs, bus, quality());
    builder.buildArena("arena.test");

    const degenerate = zeroScene.effectLayers[0] as GlowLayer;
    // NullEngine's 0-size RTT reports a junk width (`size.width || size` falsy
    // quirk); the guard only trusts finite positive numbers, so behavioral
    // assertions are the honest check here.
    const width: unknown = degenerate.mainTexture.getSize().width;
    expect(typeof width === "number" && Number.isFinite(width) && width > 0).toBe(false);
    expect(degenerate.isEnabled).toBe(false);
    expect(degenerate.shouldRender()).toBe(false);

    options.renderWidth = 512;
    options.renderHeight = 256;
    zeroEngine.onResizeObservable.notifyObservers(zeroEngine);

    const healed = zeroScene.effectLayers[0] as GlowLayer;
    expect(healed).not.toBe(degenerate);
    expect(healed.isEnabled).toBe(true);
    expect(healed.mainTexture.getSize().width).toBe(256);
    expect(healed.mainTexture.getSize().height).toBe(128);
    expect(healed.hasMesh(zeroScene.getMeshByName("skybox")!)).toBe(false);
    builder.dispose();
    zeroScene.dispose();
    zeroEngine.dispose();
  });

  it("keeps every rebuilt skybox excluded across glow-layer recreation", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const firstSkybox = scene.getMeshByName("skybox")!;
    const firstGlow = scene.effectLayers[0] as GlowLayer;
    expect(firstGlow.hasMesh(firstSkybox)).toBe(false);
    expect(firstGlow.hasMesh(scene.getMeshByName("boundsShell")!)).toBe(true);

    expect(configs.replace({ ...ARENA, version: 2 }).ok).toBe(true);
    const rebuiltSkybox = scene.getMeshByName("skybox")!;
    expect(rebuiltSkybox).not.toBe(firstSkybox);
    expect(firstGlow.hasMesh(rebuiltSkybox)).toBe(false);

    builder.setQuality(quality({ glow: { enabled: false, intensity: 0 } }));
    builder.setQuality(quality({ glow: { enabled: true, intensity: 0.2 } }));
    const recreatedGlow = scene.effectLayers[0] as GlowLayer;
    expect(recreatedGlow).not.toBe(firstGlow);
    expect(recreatedGlow.hasMesh(rebuiltSkybox)).toBe(false);

    builder.dispose();
  });

  it("rebuilds when a tier changes geometry-baked decoration", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    expect(scene.getMeshByName("spawnMarker.sp-a")).not.toBeNull();

    builder.setQuality(
      quality({
        scene: {
          skyboxEnabled: false,
          boundaryShieldShader: false,
          starfieldPoints: 0,
          spawnMarkers: false,
        },
      }),
    );
    expect(scene.getMeshByName("spawnMarker.sp-a")).toBeNull();
    expect(builder.staticsFrozen).toBe(true);

    builder.dispose();
  });

  /**
   * BUBBLE.md §C: the arena floor is gone. What used to be an equatorial ring
   * (and, before that, a grid disc at y=0) is now a shell around the whole
   * bubble, because a ship can approach the boundary at any latitude.
   */
  it("builds a bounds SHELL at the bubble's radius, not a ring or a floor", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const shell = scene.getMeshByName("boundsShell");
    expect(shell).not.toBeNull();
    // The shell spans the arena in y as well as x/z — a ring would be flat.
    const extent = shell!.getBoundingInfo().boundingBox.extendSize;
    expect(extent.x).toBeCloseTo(90, 4);
    expect(extent.y).toBeCloseTo(90, 4);
    expect(extent.z).toBeCloseTo(90, 4);

    // Retired with the floor; the invisible pick plane the Map editor needs stays.
    expect(scene.getMeshByName("groundDisc")).toBeNull();
    expect(scene.getMeshByName("boundsRing")).toBeNull();
    expect(scene.getMeshByName("groundPlane")).not.toBeNull();
    expect(scene.getMeshByName("groundPlane")!.isVisible).toBe(false);

    builder.dispose();
  });

  it("reaches as far as the mode it is played in asks, and the editor still sees the map itself", () => {
    const builder = new SceneBuilder(scene, configs, bus, quality());
    const ship = { id: "prop.test-carrier", type: "prop", version: 1, category: "structure", render: { recipe: "model.static" } };
    const mode = {
      id: "gamemode.test-wide", type: "gamemode", version: 1, name: "Wide", teams: "2v2",
      winCondition: { type: "fragLimit", count: 10 },
      carriers: { props: [ship.id], orbitRadius: 120, arenaRadius: 180, lapSec: 100, pads: [{ x: 0, y: 0, z: 0 }] },
      respawn: { enabled: false, delay: 0 },
      boundaryRule: { type: "bounce" },
      rewards: { win: 0, loss: 0, perKill: 0 },
    } satisfies Record<string, unknown>;
    expect(configs.replace(ship)).toMatchObject({ ok: true });
    expect(configs.replace(mode)).toMatchObject({ ok: true });
    const reach = () => scene.getMeshByName("boundsShell")!.getBoundingInfo().boundingBox.extendSize.y;
    builder.buildArena("arena.test", mode.id);
    expect(reach()).toBeCloseTo(180, 0);
    expect(configs.replace({ ...mode, carriers: { ...mode.carriers, arenaRadius: 150 } }).ok).toBe(true);
    expect(reach()).toBeCloseTo(150, 0);
    builder.buildArena("arena.test");
    expect(reach()).toBeCloseTo(90, 0);
    builder.dispose();
  });

  it("adds diffuse-lit terrain at the sphere-intersection floor without coupling it to shield proximity", () => {
    expect(
      configs.replace({
        ...ARENA,
        version: 2,
        bounds: { shape: "sphere", radius: 90, floorY: -30 },
      }).ok,
    ).toBe(true);
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const shell = scene.getMeshByName("boundsShell")!;
    const floor = scene.getMeshByName("terrainGround")!;
    expect(floor).not.toBeNull();
    expect(floor.position.y).toBe(-30);
    expect(floor.material).not.toBe(shell.material);
    const terrainMaterial = floor.material as StandardMaterial;
    expect(terrainMaterial).toBeInstanceOf(StandardMaterial);
    expect(terrainMaterial.disableLighting).toBe(false);
    expect(terrainMaterial.emissiveColor.equals(Color3.Black())).toBe(true);
    expect(terrainMaterial.specularColor.r).toBeLessThan(0.02);
    const floorExtent = floor.getBoundingInfo().boundingBox.extendSize;
    expect(Math.max(floorExtent.x, floorExtent.z)).toBeCloseTo(
      Math.sqrt(90 ** 2 - 30 ** 2) * 1.005,
      4,
    );

    expect(builder.updatePlayerPosition(0, -29, 0)).toBeCloseTo(61);
    // One unit above the floor is still far from the spherical shell: neither
    // the returned HUD distance nor the shield glow is floor-coupled.
    expect((shell.material as ShaderMaterial).name).toBe("mat.boundsShell.hex");

    builder.dispose();
  });

  it("uses the hex shader normally and the live plain-shell fallback on low", () => {
    const shaderBuilder = new SceneBuilder(scene, configs, bus, quality());
    shaderBuilder.buildArena("arena.test");
    expect(scene.getMeshByName("boundsShell")!.material).toBeInstanceOf(ShaderMaterial);
    shaderBuilder.dispose();

    expect(
      configs.replace({
        ...ARENA,
        version: 2,
        render: {
          ...ARENA.render,
          boundaryShield: {
            ...ARENA.render.boundaryShield,
            redTransitionDistance: 18,
          },
        },
      }).ok,
    ).toBe(true);
    const lowBuilder = new SceneBuilder(
      scene,
      configs,
      bus,
      quality({
        scene: {
          skyboxEnabled: true,
          boundaryShieldShader: false,
          starfieldPoints: 0,
          spawnMarkers: false,
        },
      }),
    );
    lowBuilder.buildArena("arena.test");
    const material = scene.getMeshByName("boundsShell")!.material as StandardMaterial;
    expect(material).toBeInstanceOf(StandardMaterial);
    expect(lowBuilder.updatePlayerPosition(0, 0, 0)).toBe(90);
    expect(material.alpha).toBe(0);
    expect(lowBuilder.updatePlayerPosition(89, 0, 0)).toBe(1);
    // Visible at contact, but CAPPED (2026-08-23): the low tier draws the shell
    // as one unmasked surface, so this alpha is literally how much of the
    // screen it tints. At the authored 1.0 it painted the whole viewport flat
    // pink with the HUD unreadable through it — playtest finding 6.
    expect(material.alpha).toBe(BOUNDARY_SHIELD_FLAT_MAX_OPACITY);
    expect(material.emissiveColor.r).toBeGreaterThan(material.emissiveColor.b);

    // Exact operator report: at distance 10 with an 18-unit transition the
    // fallback must already be visibly mixed, not remain pure authored blue.
    expect(lowBuilder.updatePlayerPosition(80, 0, 0)).toBe(10);
    const pureBlue = Color3.FromHexString(ARENA.render.boundaryShield.blueColor);
    expect(material.emissiveColor.equals(pureBlue)).toBe(false);
    expect(material.emissiveColor.r).toBeGreaterThan(pureBlue.r);
    lowBuilder.dispose();
  });
});

/**
 * The skybox panoramas have a star painted into them, and `render.skybox.sun`
 * promotes it to the arena's real key light (parallel rays along -dir).
 */
describe("SceneBuilder authored sky", () => {
  const skyDisc = { texture: "textures/planet.webp", dir: [0, 0, 2] as const, degrees: 90 };
  const skyStars = { count: 50, named: [{ name: "Home", dir: [0, 3, 0] as const, color: "#ff0000", size: 9 }] };

  /** The arena's sky with this in it, on a tier that draws invented stars when nothing better is there. */
  function sky(render: Record<string, unknown>, skyboxEnabled = true) {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    scene.activeCamera = new FreeCamera("camera", Vector3.Zero(), scene);
    const bus = new EventBus<ConfigEvents>();
    const configs = new ConfigService(async () => ({}), bus);
    expect(configs.replace(BOUNDARY_NOTIFICATION).ok).toBe(true);
    expect(configs.replace({ ...ARENA, render: { ...ARENA.render, ...render } }).ok).toBe(true);
    const tier = quality();
    const builder = new SceneBuilder(scene, configs, bus, { ...tier, scene: { ...tier.scene, skyboxEnabled } });
    builder.buildArena("arena.test");
    const done = () => [builder, scene, engine].forEach((each) => each.dispose());
    return { disc: scene.getMeshByName("skyDisc") as Mesh | null, stars: scene.getMeshByName("skyStars") as Mesh | null, scene, done };
  }
  const point = (mesh: Mesh, index: number) => Vector3.FromArray(mesh.getVerticesData(VertexBuffer.PositionKind)!, index * 3);

  it("hangs a planet at the edge of the arena, as wide as it says, where it says", () => {
    const { disc, done } = sky({ skyDisc });
    const corners = [0, 1, 2, 3].map((index) => point(disc!, index));
    for (const { x, y, z } of corners) expect([Math.abs(x), Math.abs(y), z].map(Math.round)).toEqual([90, 90, 90]);
    // The bottom left of the picture is at the bottom left of the view: +x is on the right when looking along +z.
    expect([Math.sign(corners[0]!.x), Math.sign(corners[0]!.y)]).toEqual([1, -1]);
    done();
  });

  it("draws the stars it is told to and as many more, behind the planet, the same every time", () => {
    const { disc, stars, done } = sky({ skyDisc, skyStars });
    expect(stars!.getTotalVertices()).toBe(51);
    const { x, y, z } = point(stars!, 50);
    expect([x, y, z].map(Math.round)).toEqual([0, 90, 0]);
    expect(stars!.getVerticesData(VertexBuffer.ColorKind)!.slice(-4)).toEqual(expect.objectContaining({ 0: 1, 1: 0, 2: 0, 3: 9 }));
    expect(stars!.alphaIndex).toBeLessThan(disc!.alphaIndex);
    const again = sky({ skyDisc, skyStars });
    expect(point(again.stars!, 7)).toEqual(point(stars!, 7));
    again.done();
    done();
  });

  it("leaves both out where the tier draws no sky", () => {
    const { disc, stars, done } = sky({ skyDisc, skyStars }, false);
    expect([disc, stars]).toEqual([null, null]);
    done();
  });
});

describe("SceneBuilder sun key light", () => {
  let engine: NullEngine;
  let scene: Scene;
  let configs: ConfigService;
  let bus: EventBus<ConfigEvents>;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    bus = new EventBus<ConfigEvents>();
    configs = new ConfigService(async () => ({}), bus);
    expect(configs.replace(BOUNDARY_NOTIFICATION).ok).toBe(true);
  });

  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  function build(sun: unknown): {
    dir: DirectionalLight;
    hemi: HemisphericLight;
    builder: SceneBuilder;
  } {
    expect(
      configs.replace({
        ...ARENA,
        render: { ...ARENA.render, skybox: { ...ARENA.render.skybox, ...(sun ? { sun } : {}) } },
      }).ok,
    ).toBe(true);
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    return {
      dir: scene.getLightByName("arenaDirLight") as DirectionalLight,
      hemi: scene.getLightByName("arenaHemiLight") as HemisphericLight,
      builder,
    };
  }

  it("shines the key light ALONG -dir with the authored colour and intensity", () => {
    // The shipped deep-field star.
    const { dir, builder } = build({ dir: [0.777, 0.309, 0.55], color: "#ffecc8", intensity: 1.1 });
    expect(dir).toBeInstanceOf(DirectionalLight);
    // Parallel rays travelling the opposite way to the bearing of the star, so a
    // lit face points back at it.
    // Re-normalized defensively, so a hand-authored vector 0.1% off unit length
    // (as the shipped one is) does not become a 0.1% intensity error.
    expect(dir.direction.length()).toBeCloseTo(1, 6);
    expect(dir.direction.x).toBeCloseTo(-0.777, 2);
    expect(dir.direction.y).toBeCloseTo(-0.309, 2);
    expect(dir.direction.z).toBeCloseTo(-0.55, 2);
    expect(dir.intensity).toBeCloseTo(1.1, 6);
    const authored = Color3.FromHexString("#ffecc8");
    expect(dir.diffuse.r).toBeCloseTo(authored.r, 4);
    expect(dir.diffuse.g).toBeCloseTo(authored.g, 4);
    expect(dir.diffuse.b).toBeCloseTo(authored.b, 4);
    builder.dispose();
  });

  it("keeps a soft ambient fill, leaning toward the star, so shadows are not black", () => {
    const { hemi, builder } = build({
      dir: [-0.677, -0.208, -0.706],
      color: "#dce4ff",
      intensity: 1,
    });
    expect(hemi).toBeInstanceOf(HemisphericLight);
    expect(hemi.intensity).toBeCloseTo(ARENA.lighting.ambientIntensity, 6);
    expect(hemi.intensity).toBeGreaterThan(0);
    // Sky side of the fill faces the star, rather than fighting it from world-up.
    expect(hemi.direction.x).toBeCloseTo(-0.677, 3);
    expect(hemi.direction.y).toBeCloseTo(-0.208, 3);
    builder.dispose();
  });

  it("falls back to the generic rig for an arena with no authored sun", () => {
    const { dir, hemi, builder } = build(null);
    // The pre-sun default rig, unchanged: fixed direction, arena-authored
    // intensity, and world-up ambient.
    expect(dir.intensity).toBeCloseTo(ARENA.lighting.directionalIntensity, 6);
    expect(dir.direction.y).toBeCloseTo(-1, 6);
    expect(hemi.direction.y).toBeCloseTo(1, 6);
    builder.dispose();
  });
});

/**
 * The sky is BACKGROUND. The panorama and the drawn star hold a FIXED offset
 * from the viewer, so neither parallaxes nor changes apparent size wherever in
 * the bubble a ship flies.
 *
 * Babylon's own `mesh.infiniteDistance` cannot deliver that here: it only
 * translates UNPARENTED nodes, and every sky node hangs off `arenaRoot` so a
 * rebuild disposes it with the arena. Left to the flag alone the star sat at a
 * fixed WORLD point — on Parker Point (bubble radius 126, star parked at 220)
 * that swelled the disc past 2x on the approach, which is the bug this covers.
 */
describe("SceneBuilder camera-pinned sky", () => {
  const STAR = {
    dir: [1, 0, 0],
    apparentSize: 2.66,
    core: "#fff4d2",
    shell: "#ff8a1e",
    corona: "#ff9433",
    speed: 1,
  } as const;
  const STAR_ARENA = {
    ...ARENA,
    render: { ...ARENA.render, star: STAR },
  } satisfies Record<string, unknown>;

  let engine: NullEngine;
  let scene: Scene;
  let camera: FreeCamera;
  let configs: ConfigService;
  let bus: EventBus<ConfigEvents>;
  let builder: SceneBuilder;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    camera = new FreeCamera("camera", Vector3.Zero(), scene);
    scene.activeCamera = camera;
    bus = new EventBus<ConfigEvents>();
    configs = new ConfigService(async () => ({}), bus);
    expect(configs.replace(BOUNDARY_NOTIFICATION).ok).toBe(true);
    expect(configs.replace(STAR_ARENA).ok).toBe(true);
    builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
  });

  afterEach(() => {
    builder.dispose();
    scene.dispose();
    engine.dispose();
  });

  /** Where a sky mesh sits relative to the viewer after a frame at `at`. */
  function offsetFromCamera(name: string, at: Vector3): Vector3 {
    camera.position.copyFrom(at);
    scene.render();
    return scene.getMeshByName(name)!.getAbsolutePosition().subtract(camera.globalPosition);
  }

  it("keeps the star round the viewer and behind everything else, wherever the ship flies", () => {
    const star = scene.getMeshByName("arena.arena.test.star");
    expect(star).not.toBeNull();

    // Centred on the eye, so it neither slides nor swells on the way across the bubble.
    for (const at of [Vector3.Zero(), new Vector3(120, 0, 0), new Vector3(-80, 40, 110)]) {
      expect(offsetFromCamera(star!.name, at).length()).toBeCloseTo(0, 3);
    }
    // Every point of it is farther than one end of the arena is from the other,
    // so no hull or rock is ever behind it, and none of it is behind the panorama.
    const span = 2 * (STAR_ARENA.bounds as { radius: number }).radius;
    const corners = star!.getVerticesData("position")!;
    let toward = 0;
    for (let i = 0; i < corners.length; i += 3) {
      const corner = Vector3.TransformNormal(Vector3.FromArray(corners, i), star!.getWorldMatrix());
      expect(corner.length()).toBeGreaterThan(span);
      expect(corner.length()).toBeLessThan(1.5 * span);
      toward = Math.max(toward, corner.x / corner.length());
      expect(corner.x).toBeGreaterThan(-1e-3);
    }
    expect(toward).toBeCloseTo(1, 5);
  });

  it("does not turn the star with the viewer", () => {
    const star = scene.getMeshByName("arena.arena.test.star")!;
    scene.render();
    const before = star.getWorldMatrix().clone();
    camera.setTarget(new Vector3(-3, 1, 8));
    scene.render();
    expect(star.getWorldMatrix().equals(before)).toBe(true);
  });

  it("keeps the panorama centred on the viewer", () => {
    expect(offsetFromCamera("skybox", new Vector3(90, -25, 60)).length()).toBeCloseTo(0, 3);
  });

  it("drops the pin with the arena, so a disposed star is never written to", () => {
    const star = scene.getMeshByName("arena.arena.test.star")!;
    builder.setVisible(true);
    scene.render();
    builder.dispose();
    expect(star.isDisposed()).toBe(true);
    // A live observer here would write through a disposed mesh on the next frame.
    expect(() => scene.render()).not.toThrow();
  });
});

describe("SceneBuilder spawn markers + editor override", () => {
  let engine: NullEngine;
  let scene: Scene;
  let configs: ConfigService;
  let bus: EventBus<ConfigEvents>;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    bus = new EventBus<ConfigEvents>();
    configs = new ConfigService(async () => ({}), bus);
    expect(configs.replace(BOUNDARY_NOTIFICATION).ok).toBe(true);
    expect(configs.replace(ARENA).ok).toBe(true);
  });

  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  /** The shipped tiers all set `spawnMarkers: false` (players must not see them). */
  function shippedQuality(): SceneQuality {
    return quality({
      scene: {
        skyboxEnabled: true,
        boundaryShieldShader: true,
        starfieldPoints: 0,
        spawnMarkers: false,
      },
    });
  }

  it("draws no spawn gizmos on a shipped tier", () => {
    const builder = new SceneBuilder(scene, configs, bus, shippedQuality());
    builder.buildArena("arena.test");
    expect(scene.getMeshByName("spawnMarker.sp-a")).toBeNull();
    expect(scene.getMeshByName("spawnMarker.sp-b")).toBeNull();
    builder.dispose();
  });

  it("the editor override brings them back, and releasing it hides them again", () => {
    const builder = new SceneBuilder(scene, configs, bus, shippedQuality());
    builder.buildArena("arena.test");

    builder.setSpawnMarkerOverride(true);
    expect(scene.getMeshByName("spawnMarker.sp-a")).not.toBeNull();
    expect(scene.getMeshByName("spawnMarker.sp-b")).not.toBeNull();

    builder.setSpawnMarkerOverride(null);
    expect(scene.getMeshByName("spawnMarker.sp-a")).toBeNull();
    builder.dispose();
  });

  it("survives a quality swap while the editor override is held", () => {
    const builder = new SceneBuilder(scene, configs, bus, shippedQuality());
    builder.buildArena("arena.test");
    builder.setSpawnMarkerOverride(true);
    // A tier change rebuilds the arena; the override must outlive the rebuild or
    // the Quality panel would silently blind the Map editor.
    builder.setQuality(
      quality({
        scene: {
          skyboxEnabled: false,
          boundaryShieldShader: false,
          starfieldPoints: 0,
          spawnMarkers: false,
        },
      }),
    );
    expect(scene.getMeshByName("spawnMarker.sp-a")).not.toBeNull();
    builder.dispose();
  });
});

describe("boundary shader float32 safety contract", () => {
  it("wraps local UV before bounded cell math and clamps pattern before opacity", () => {
    expect(BOUNDARY_FRAGMENT).toContain("precision highp float");
    expect(BOUNDARY_FRAGMENT).toContain("vec2 unitDomain = fract(vUV)");
    expect(BOUNDARY_FRAGMENT).toContain("clamp(hexDensity, 1.0, 128.0)");
    expect(BOUNDARY_FRAGMENT).not.toMatch(/world(Pos|Position)|vWorld/i);
    expect(BOUNDARY_FRAGMENT).toContain("float safeLineWidth = clamp(hexLineWidth, 0.002, 0.08)");
    expect(BOUNDARY_FRAGMENT).toContain("float safePattern = clamp(line, 0.0, 1.0)");
    expect(BOUNDARY_FRAGMENT).toContain("float safeOpacity = clamp(opacity, 0.0, 1.0)");
    expect(BOUNDARY_FRAGMENT).toContain("safePattern * safeOpacity");
  });
});

describe("SceneBuilder props and authored box bounds", () => {
  let engine: NullEngine;
  let scene: Scene;
  let configs: ConfigService;
  let bus: EventBus<ConfigEvents>;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    bus = new EventBus<ConfigEvents>();
    configs = new ConfigService(() => Promise.resolve(null), bus);
    expect(configs.replace(BOUNDARY_NOTIFICATION).ok).toBe(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    scene.dispose();
    engine.dispose();
  });

  it("builds one ceiling plus four hex-shader walls and ignores floorY for proximity", () => {
    expect(
      configs.replace({
        ...ARENA,
        bounds: { shape: "box", width: 100, height: 80, floorY: -25, ceilingY: 30 },
      }).ok,
    ).toBe(true);
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    const ceiling = scene.getMeshByName("boundsBoxCeiling")!;
    const walls = scene.meshes.filter((mesh) => mesh.name.startsWith("boundsBoxWall"));
    expect(ceiling.position.y).toBe(30);
    expect(walls).toHaveLength(4);
    expect(ceiling.material).toBeInstanceOf(ShaderMaterial);
    expect(walls.every((wall) => wall.material === ceiling.material)).toBe(true);
    // Centered box faces are not submitted; re-entry has a 2u hysteresis band.
    builder.updatePlayerPosition(0, 0, 0);
    expect([ceiling, ...walls].every((mesh) => !mesh.isEnabled())).toBe(true);
    builder.updatePlayerPosition(49, 0, 0);
    expect([ceiling, ...walls].every((mesh) => mesh.isEnabled())).toBe(true);
    builder.updatePlayerPosition(19, 0, 0); // 31u: outside 30u band, inside 32u release threshold
    expect([ceiling, ...walls].every((mesh) => mesh.isEnabled())).toBe(true);
    expect(builder.updatePlayerPosition(0, -24, 0)).toBe(40); // nearest wall, not the one-unit floor gap
    expect(builder.updatePlayerPosition(0, 28, 0)).toBe(2);
    expect(builder.updatePlayerPosition(49, 0, 0)).toBe(1);
    builder.dispose();
  });

  it("lays the hexagons out regularly on box faces of any shape", () => {
    expect(
      configs.replace({
        ...ARENA,
        bounds: { shape: "box", width: 100, height: 80, floorY: -25, ceilingY: 30 },
      }).ok,
    ).toBe(true);
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    // The pattern repeats equally often along u and v, so a face half as tall needs half the v.
    for (const [name, width, height] of [
      ["boundsBoxCeiling", 100, 80],
      ["boundsBoxWallNorth", 100, 55],
      ["boundsBoxWallEast", 80, 55],
    ] as const) {
      const uvs = Array.from(scene.getMeshByName(name)!.getVerticesData(VertexBuffer.UVKind)!);
      expect(Math.max(...uvs.filter((_uv, i) => i % 2 === 0)), `${name} across`).toBeCloseTo(width / 100);
      expect(Math.max(...uvs.filter((_uv, i) => i % 2 === 1)), `${name} up`).toBeCloseTo(height / 100);
    }
    builder.dispose();
  });

  it("instantiates transformed non-pickable prop hierarchies and skips a missing config", async () => {
    vi.spyOn(SceneLoader, "ImportMeshAsync").mockImplementation(() => {
      const part = MeshBuilder.CreateBox("propPart", { size: 1 }, scene);
      return Promise.resolve({ meshes: [part] } as unknown as ISceneLoaderAsyncResult);
    });
    expect(
      configs.replace({
        id: "prop.wall",
        type: "prop",
        version: 1,
        name: "Wall",
        category: "structure",
        impactDamage: 0,
        render: { recipe: "model.static", model: "props/wall.glb" },
      }).ok,
    ).toBe(true);
    expect(
      configs.replace({
        id: "prop.missing",
        type: "prop",
        version: 1,
        name: "Temporarily present",
        category: "decor",
        impactDamage: 0,
        render: { recipe: "model.static", model: "props/missing.glb" },
      }).ok,
    ).toBe(true);
    expect(
      configs.replace({
        ...ARENA,
        propPlacements: [
          {
            propId: "prop.wall",
            position: { x: 4, y: 5, z: 6 },
            rotation: { x: 0.2, y: 0.3, z: 0.4 },
            scale: 2,
          },
          { propId: "prop.missing", position: { x: 0, z: 0 } },
        ],
      }).ok,
    ).toBe(true);
    const originalGet = configs.get.bind(configs);
    vi.spyOn(configs, "get").mockImplementation(((type: string, id: string) =>
      type === "prop" && id === "prop.missing"
        ? undefined
        : originalGet(type as never, id)) as typeof configs.get);
    const builder = new SceneBuilder(scene, configs, bus, quality());
    expect(() => builder.buildArena("arena.test")).not.toThrow();
    await vi.waitFor(() =>
      expect(scene.transformNodes.some((node) => node.name.startsWith("prop.0"))).toBe(true),
    );

    const instance = scene.transformNodes.find((node) => node.name.startsWith("prop.0"))!;
    expect(instance.position.asArray()).toEqual([4, 5, 6]);
    expect(instance.rotation.asArray()).toEqual([0.2, 0.3, 0.4]);
    expect(instance.scaling.asArray()).toEqual([2, 2, 2]);
    expect(instance.getChildMeshes().every((mesh) => mesh.isPickable === false)).toBe(true);
    expect(scene.transformNodes.filter((node) => node.name.startsWith("prop.")).length).toBe(1);
    builder.setVisible(false);
    expect(builder.staticsFrozen).toBe(false);
    builder.dispose();
  });

  it("shows props that were placed while the arena was hidden", async () => {
    vi.spyOn(SceneLoader, "ImportMeshAsync").mockImplementation(() => {
      const part = MeshBuilder.CreateBox("propPart", { size: 1 }, scene);
      return Promise.resolve({ meshes: [part] } as unknown as ISceneLoaderAsyncResult);
    });
    expect(
      configs.replace({
        id: "prop.wall",
        type: "prop",
        version: 1,
        name: "Wall",
        category: "structure",
        impactDamage: 0,
        render: { recipe: "model.static", model: "props/wall-hidden.glb" },
      }).ok,
    ).toBe(true);
    expect(
      configs.replace({ ...ARENA, propPlacements: [{ propId: "prop.wall", position: { x: 4, z: 6 } }] }).ok,
    ).toBe(true);
    const placed = () => scene.transformNodes.find((node) => node.name.startsWith("prop.0"));
    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    await vi.waitFor(() => expect(placed()).toBeDefined());

    // Back in the menu, the player picks another quality: the arena is rebuilt out of sight.
    builder.setVisible(false);
    const before = placed();
    const next = quality();
    builder.setQuality({ ...next, scene: { ...next.scene, starfieldPoints: next.scene.starfieldPoints + 1 } });
    await vi.waitFor(() => {
      expect(placed()).toBeDefined();
      expect(placed()).not.toBe(before);
    });
    expect(placed()!.isEnabled()).toBe(false);

    builder.setVisible(true);
    expect(placed()!.isEnabled()).toBe(true);
    expect(placed()!.getChildMeshes().every((mesh) => mesh.isEnabled())).toBe(true);
    builder.dispose();
  });

  it("compiles vertex-colored PBR props with VERTEXCOLOR before freezing", async () => {
    const positions = [-1, 0, 0, 1, 0, 0, 0, 1, 0];
    const indices = [0, 1, 2];
    const normals = new Array<number>(positions.length).fill(0);
    VertexData.ComputeNormals(positions, indices, normals);
    const material = new PBRMaterial("RIFT_ROCK", scene);
    material.albedoColor = Color3.White();
    material.metallic = 0;
    material.roughness = 0.96;
    material.backFaceCulling = false;

    vi.spyOn(SceneLoader, "ImportMeshAsync").mockImplementation(async () => {
      const part = new Mesh("riftChunk", scene);
      part.setVerticesData(VertexBuffer.PositionKind, positions);
      part.setVerticesData(VertexBuffer.NormalKind, normals);
      part.setIndices(indices);
      part.material = material;
      // Reproduce the stale-effect half of the live ordering: the material has
      // previously become ready for this mesh without COLOR_0, then the glTF
      // vertex stream is present by the time SceneBuilder receives the model.
      scene.render();
      expect(String(part.subMeshes[0]?.effect?.defines)).not.toContain("#define VERTEXCOLOR");
      part.setVerticesData(
        VertexBuffer.ColorKind,
        [0.03, 0.03, 0.03, 0.57, 0.57, 0.57, 0.3, 0.3, 0.3],
        false,
        3,
      );
      material.freeze();
      return { meshes: [part] } as unknown as ISceneLoaderAsyncResult;
    });
    expect(
      configs.replace({
        id: "prop.rift-chunk",
        type: "prop",
        version: 1,
        name: "Rift chunk",
        category: "terrain",
        impactDamage: 0,
        render: { recipe: "model.static", model: "props/rift-chunk.glb" },
      }).ok,
    ).toBe(true);
    expect(
      configs.replace({
        ...ARENA,
        propPlacements: [{ propId: "prop.rift-chunk", position: { x: 0, z: 0 } }],
      }).ok,
    ).toBe(true);
    scene.activeCamera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);

    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");

    await vi.waitFor(() => expect(material.isFrozen).toBe(true));
    const propMesh = scene.meshes.find((mesh) => mesh.name.includes("prop.0.riftChunk"));
    expect(propMesh?.isVerticesDataPresent(VertexBuffer.ColorKind)).toBe(true);
    expect(propMesh?.useVertexColors).toBe(true);
    scene.render();
    expect(scene.getActiveMeshes().data).toContain(propMesh);
    expect(propMesh?.subMeshes?.length).toBeGreaterThan(0);
    const compiledDefines = scene.getMeshByName("riftChunk")?.subMeshes?.[0]?.effect?.defines;
    expect(String(compiledDefines)).toContain("#define VERTEXCOLOR");

    // Lamplight painted on the ground lights it, but only a real lamp gets a halo.
    const lamp = new PBRMaterial("LAMP", scene);
    lamp.emissiveIntensity = 0.5;
    const halo = (on: PBRMaterial): number[] => {
      on.emissiveColor = Color3.White();
      const color = new Color4();
      const mesh = propMesh as unknown as Mesh;
      (scene.effectLayers[0] as GlowLayer).customEmissiveColorSelector(mesh, mesh.subMeshes[0]!, on, color);
      return color.asArray();
    };
    expect(halo(material)).toEqual([0, 0, 0, 1]);
    expect(halo(lamp)).toEqual([0.5, 0.5, 0.5, 1]);
    builder.dispose();
  });

  it("waits for prop textures before freezing the sampler-enabled PBR effect", async () => {
    const material = new PBRMaterial("RIFT_FLOOR", scene);
    const texture = RawTexture.CreateRGBTexture(new Uint8Array([120, 100, 80]), 1, 1, scene, false, false);
    let textureReady = false;
    vi.spyOn(texture, "isReady").mockImplementation(() => textureReady);
    material.albedoTexture = texture;
    material.metallic = 0;
    material.roughness = 1;

    vi.spyOn(SceneLoader, "ImportMeshAsync").mockImplementation(async () => {
      const part = MeshBuilder.CreateBox("gatedRiftChunk", { size: 1 }, scene);
      part.material = material;
      return { meshes: [part] } as unknown as ISceneLoaderAsyncResult;
    });
    expect(
      configs.replace({
        id: "prop.gated-rift-chunk",
        type: "prop",
        version: 1,
        name: "Gated rift chunk",
        category: "terrain",
        impactDamage: 0,
        render: { recipe: "model.static", model: "props/gated-rift-chunk.glb" },
      }).ok,
    ).toBe(true);
    expect(
      configs.replace({
        ...ARENA,
        propPlacements: [{ propId: "prop.gated-rift-chunk", position: { x: 0, z: 0 } }],
      }).ok,
    ).toBe(true);
    scene.activeCamera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);

    const builder = new SceneBuilder(scene, configs, bus, quality());
    builder.buildArena("arena.test");
    await vi.waitFor(() => expect(scene.getMeshByName("gatedRiftChunk")).not.toBeNull());
    expect(material.isFrozen).toBe(false);

    textureReady = true;
    texture.onLoadObservable.notifyObservers(texture);
    await vi.waitFor(() => expect(material.isFrozen).toBe(true));
    scene.render();
    const defines = scene.getMeshByName("gatedRiftChunk")?.subMeshes[0]?.effect?.defines;
    expect(String(defines)).toContain("#define ALBEDO");
    builder.dispose();
  });

});
