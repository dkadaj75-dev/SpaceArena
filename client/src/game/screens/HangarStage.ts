import {
  Color3,
  InstancedMesh,
  PointerEventTypes,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
  type Material,
  type Mesh,
  type Observer,
  type PointerInfo,
  type Scene,
} from "@babylonjs/core";
import {
  hardpointsOf,
  isEngineBay,
  moduleModelPath,
  type ConfigService,
  type ModuleConfig,
  type ModuleSnapshot,
  type PropConfig,
  type ShipConfig,
  type ShipSnapshot,
  type ThemeConfig,
} from "@space-arena/shared";
import type { AssetRegistry, ModelMaster } from "../../core/AssetRegistry.js";
import { pinInstanceLod0 } from "../../core/modelLod.js";
import type { ModelLoadQueue } from "../../core/modelLoadQueue.js";
import { cosmeticById } from "../cosmetics.js";
import { frameShip, type CoveredEdges, type SeenPoint, type ViewportRect } from "../hangarLayout.js";
import { juiceSettingsOf } from "../juice/juiceSettings.js";
import { hangLandingGear, loadLandingGear } from "../landingGear.js";
import { ShipPaintBank } from "../shipPaint.js";
import { ShipSocketRig, type ParticleQuality } from "../ShipSocketRig.js";
import { swapFrame, SWAP_DISTANCE_RADII, SWAP_DURATION_SEC } from "../shipSwap.js";
import { contentUrl } from "../skinTexture.js";
import { HANGAR_STAGE_ALPHA, HANGAR_STAGE_BETA, type TacticalCamera } from "../TacticalCamera.js";
import { HANGAR_LIFT_PROP, HANGAR_ROOM_PROP, HANGAR_ROOM_REACH, HangarBay } from "./HangarBay.js";

/** Far from the arena (radius 90): nothing else renders out here. */
const STAGE_POS = new Vector3(0, 5, 300);
const THEME_ID = "theme.default";
/** The whole ship is never shown from nearer than this, in ship radii: turned side on, a long one still has to fit. */
const OVERVIEW_NEAREST_RADII = 1.6;
/** How far back the camera stands from an engine, for each unit its nozzles spread, and how near at the least. */
const ENGINE_DISTANCE = 3.7;
const ENGINE_NEAREST = 1.6;
/** While the camera is at the engine it runs at this throttle, so its flame can be judged too. */
const ENGINE_TEST_THROTTLE = 0.3;
/** How close the camera comes to one hardpoint, for a mount of scale 1, and how far it looks past it towards the hull. */
const CLOSE_UP_DISTANCE = 2.1;
const CLOSE_UP_LEAN = 0.25;
/** How near the pilot may zoom: to a hardpoint, and to the whole ship in ship radii, where nearer would be inside it. */
const NEAREST_CLOSE_UP = 1.2;
const NEAREST_SHIP_RADII = 0.6;
/** How quickly the camera settles on a new view (1/s). */
const CAMERA_GAIN = 5.5;
/** A module drops onto its mount from this high, over this long. */
const INSTALL_HEIGHT = 0.55;
const INSTALL_SEC = 0.28;
/** How many points of a hull are enough to know its outline from any side. */
const OUTLINE_POINTS = 4000;
/** How far a module reaches from its mount, for a mount of scale 1. */
const MODULE_REACH = 0.36;
/** The loading screen gives up waiting for the first full picture after this long. */
const FIRST_PICTURE_MS = 5000;
/** A tap moves less than this, and is over sooner. */
const TAP_SLACK_PX = 8;
const TAP_MS = 450;
/** Grace before a clock finishes a ship swap that no frame ever drew. */
const SWAP_GUARD_SLACK_MS = 120;

export interface StagedShip {
  ship: ShipConfig;
  /** Not bought yet: shown as a dark shape, without modules. */
  locked: boolean;
  /** In hardpoint order. */
  moduleIds: readonly (string | null)[];
  cosmeticId: string | null;
}

/** A camera pose the stage is easing towards. */
interface CameraMove {
  radius: number;
  alpha: number;
  beta: number;
}

type Furniture = Promise<ModelMaster | null> | undefined;

interface Slide {
  direction: -1 | 1;
  startedAtMs: number;
  distance: number;
  swapped: boolean;
  onSwap: () => void;
  onDone: () => void;
}

/**
 * The hangar's 3D half: the ship standing in its bay, the modules on it, and the
 * camera that shows either the whole ship or one of its hardpoints up close.
 *
 * It uses the game's own scene and camera, on a stage far outside the arena, and
 * the camera is confined to the part of the screen the panel leaves free.
 */
export class HangarStage {
  /** Runs once a frame after everything has moved, so what is drawn over the ship can follow it. */
  onFrame: () => void = () => undefined;
  onLoading: (loading: boolean) => void = () => undefined;
  /** A tap on the ship's window that was not a drag, in pixels from its top left. */
  onTap: (x: number, y: number) => void = () => undefined;

  private readonly root: TransformNode;
  /** Carries the ship, so a swap can slide it without moving the bay. */
  private readonly pivot: TransformNode;
  private readonly paint: ShipPaintBank;
  private staged: StagedShip | null = null;
  /** The ship itself: an instance of its hull, or a dark clone while it is locked. */
  private hull: InstancedMesh | Mesh | null = null;
  private gear: Mesh | null = null;
  private rig: ShipSocketRig | null = null;
  private bay: HangarBay | null = null;
  /** The room and the lift under the ship, on their way since the hangar was opened. */
  private furniture: { room: Furniture; lift: Furniture } | null = null;
  private bayRadius = 0;
  /** Lowest point of the ship below its own centre: where the lift's deck has to be. */
  private footing = 0;
  private lockedMaterial: StandardMaterial | null = null;
  /** Width over height of the ship's window, and what is drawn over its edges. */
  private aspect = 1;
  private covered: CoveredEdges = { top: 0, bottom: 0, sides: 0 };

  private readonly focus = new Vector3();
  private readonly focusGoal = new Vector3();
  private readonly shipCentre = new Vector3();
  /** Where the camera looks to show all of it. */
  private readonly wholeShip = new Vector3();
  private shipRadius = 3;
  private overviewRadius = 9;
  private move: CameraMove | null = null;
  private closeUpIndex: number | null = null;

  private slide: Slide | null = null;
  private slideGuard: ReturnType<typeof setTimeout> | null = null;
  /** Hardpoint index → seconds since a module started dropping onto it. */
  private readonly installs = new Map<number, { t: number; rest: Vector3; up: Vector3 }>();
  private readonly fitTokens = new Map<number, number>();

  private idle: ModuleSnapshot[] = [];
  private readonly idleNow = parkedShip();
  private readonly idleBefore = parkedShip();
  private readonly testFire = parkedShip();
  private clock = 0;
  private frameObserver: Observer<Scene> | null = null;
  private drawnObserver: Observer<Scene> | null = null;
  private pointerObserver: Observer<PointerInfo> | null = null;
  /** Where and when the finger went down, while it can still turn out to be a tap. */
  private pressed: { x: number; y: number; t: number } | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly configs: ConfigService,
    private readonly assets: AssetRegistry,
    private readonly queue: ModelLoadQueue,
    private readonly camera: TacticalCamera,
    private readonly particles?: ParticleQuality,
  ) {
    this.paint = new ShipPaintBank(scene, configs);
    this.root = new TransformNode("hangarStage", scene);
    this.root.position.copyFrom(STAGE_POS);
    this.pivot = new TransformNode("hangarShipPivot", scene);
    this.pivot.parent = this.root;
  }

  // --- visits ----------------------------------------------------------------

  open(): void {
    this.release();
    // The bay brings its own light, so models show their authored materials for
    // the visit and go back to the match-safe ones afterwards.
    this.assets.setHangarMaterialMode(true);
    this.camera.setHangarMode(true);
    // A match leaves the shared camera rolled and at any angle: level it first.
    this.camera.resetStageOrbit(this.root.position);
    this.focus.copyFrom(this.root.position);
    this.focusGoal.copyFrom(this.focus);
    this.closeUpIndex = null;
    this.move = null;
    this.furniture = { room: this.propModel(HANGAR_ROOM_PROP), lift: this.propModel(HANGAR_LIFT_PROP) };
    this.frameObserver = this.scene.onBeforeRenderObservable.add(() => this.tick());
    this.drawnObserver = this.scene.onAfterRenderObservable.add(() => this.onFrame());
    this.pointerObserver = this.scene.onPointerObservable.add((info) => this.onPointer(info));
  }

  private propModel(prop: string): Furniture {
    const render = this.configs.get<PropConfig>("prop", prop)?.render;
    return render && this.assets.ensureModel(render, { mergeParts: false });
  }

  /** Resolves once the room is there to be shown: a ship on black with walls arriving later is no entrance. */
  async furnished(): Promise<void> {
    await Promise.all([this.furniture?.room, this.furniture?.lift]);
  }

  /**
   * Resolves once everything staged has been drawn. Modules reach their mounts a
   * moment after the ship does, and materials compile while the scene is already on
   * screen: until both are done, there are holes in the picture.
   */
  drawn(): Promise<void> {
    return new Promise((resolve) => {
      let fitted = false;
      let frames = 0;
      const mounts = (this.staged?.moduleIds ?? []).map((_, i) => this.rig?.mountAt(i)?.ready);
      void Promise.all(mounts).then(() => { fitted = true; });
      const done = (): void => {
        this.scene.onAfterRenderObservable.remove(watch);
        clearTimeout(timer);
        resolve();
      };
      const watch = this.scene.onAfterRenderObservable.add(() => {
        if (fitted && this.scene.isReady() && ++frames >= 2) done();
      });
      const timer = setTimeout(done, FIRST_PICTURE_MS);
    });
  }

  /** Dragging turns the ship. A press that stays where it is counts as a tap. */
  private onPointer(info: PointerInfo): void {
    if (info.type !== PointerEventTypes.POINTERDOWN && info.type !== PointerEventTypes.POINTERUP) return;
    const { clientX: x, clientY: y, isPrimary } = info.event as PointerEvent;
    const t = performance.now();
    const from = this.pressed;
    // A second finger is a pinch: neither of the two is a tap any more.
    this.pressed = info.type === PointerEventTypes.POINTERDOWN && isPrimary !== false ? { x, y, t } : null;
    if (info.type === PointerEventTypes.POINTERDOWN || !from) return;
    if (Math.hypot(x - from.x, y - from.y) < TAP_SLACK_PX && t - from.t < TAP_MS) this.onTap(x, y);
  }

  close(): void {
    this.abandonSlide();
    this.release();
    this.camera.setStageViewport(null);
    this.camera.setHangarMode(false);
    // Taken down rather than hidden: a particle system keeps running, and
    // costing, for as long as it exists.
    this.staged = null;
    this.clear();
    this.bay?.dispose();
    this.bay = null;
    this.bayRadius = 0;
    this.assets.setHangarMaterialMode(false);
  }

  private release(): void {
    if (this.frameObserver) this.scene.onBeforeRenderObservable.remove(this.frameObserver);
    if (this.drawnObserver) this.scene.onAfterRenderObservable.remove(this.drawnObserver);
    if (this.pointerObserver) this.scene.onPointerObservable.remove(this.pointerObserver);
    this.frameObserver = null;
    this.drawnObserver = null;
    this.pointerObserver = null;
    this.pressed = null;
  }

  dispose(): void {
    this.close();
    this.lockedMaterial?.dispose();
    this.paint.dispose();
    this.root.dispose();
  }

  // --- the ship ----------------------------------------------------------------

  /** Put a ship in the bay, or rebuild the one that is there around a new paint. */
  show(staged: StagedShip | null): void {
    this.staged = staged;
    this.clear();
    if (!staged) return;
    const { ship, locked, moduleIds, cosmeticId } = staged;

    const ready = !ship.render.model || this.queue.hasLoaded(ship.id);
    this.onLoading(!ready);
    if (!ready) {
      void this.queue.prioritize({ id: ship.id, render: ship.render }).then(() => {
        if (this.staged !== staged || !this.frameObserver) return;
        this.show(staged);
        this.frame();
      });
      return;
    }

    const master = this.paint.masterFor(this.assets.getShipMaster(ship.render), ship, cosmeticId);
    if (locked) {
      // A clone, because an instance shares its master's material and would
      // black out every other copy of the ship.
      const shape = master.clone(`hangarLocked.${ship.id}`, this.pivot);
      const dark = this.lockedShipMaterial();
      for (const mesh of [shape, ...shape.getChildMeshes(false)]) mesh.material = dark;
      shape.setEnabled(true);
      this.park(shape, master, dark);
      return;
    }

    const hull = master.createInstance(`hangarPreview.${ship.id}`);
    pinInstanceLod0(hull);
    hull.parent = this.pivot;
    this.park(hull, master);
    this.rig = new ShipSocketRig(
      this.scene, this.configs, this.assets, ship, hull, moduleIds, this.particles,
      juiceSettingsOf(this.configs.get<ThemeConfig>("theme", THEME_ID)),
      { isLocal: true, hull: master },
      cosmeticById(this.configs, cosmeticId ?? ""),
    );
    this.idle = parkedModules(moduleIds);
  }

  private clear(): void {
    this.rig?.dispose();
    this.rig = null;
    this.hull?.dispose(false, false);
    this.hull = null;
    this.gear?.dispose(false, false);
    this.gear = null;
    this.installs.clear();
    this.fitTokens.clear();
    this.idle = [];
    this.clock = 0;
  }

  /** Stand the ship on its landing gear, with the lift's deck raised to meet it. */
  private park(hull: InstancedMesh | Mesh, master: Mesh, silhouette?: Material): void {
    hull.isPickable = false;
    hull.position.setAll(0);
    this.hull = hull;
    this.bay?.addShadowCaster(hull);
    this.standOn(master);
    void loadLandingGear(this.assets, this.staged!.ship.render).then((gear) => {
      // The pilot may have moved on while the legs were loading.
      if (!gear || this.hull !== hull) return;
      this.gear = hangLandingGear(gear, master, this.pivot, silhouette);
      this.bay?.addShadowCaster(this.gear);
      this.standOn(gear);
    });
  }

  private standOn(lowest: Mesh): void {
    this.footing = lowest.getBoundingInfo().boundingBox.minimum.y;
    this.bay?.standAt(this.footing);
  }

  /** The room and every lamp's reach are sized from the ship, so each one fills its berth alike. */
  private rebuildBay(hullRadius: number): void {
    const padRadius = Math.max(4, hullRadius * 2.1);
    if (this.bay && Math.abs(this.bayRadius - padRadius) < 0.01) return;
    this.bay?.dispose();
    this.bayRadius = padRadius;
    this.bay = new HangarBay(this.scene, this.root, {
      padRadius,
      ...this.furniture,
      reflections: contentUrl("props/textures/kit/hangar"),
    });
    if (this.hull) this.bay.addShadowCaster(this.hull);
    if (this.gear) this.bay.addShadowCaster(this.gear);
    this.bay.standAt(this.footing);
  }

  /** Dark enough that the detail stays something to unlock, light enough to show the shape on offer. */
  private lockedShipMaterial(): StandardMaterial {
    if (!this.lockedMaterial) {
      const dark = new StandardMaterial("hangarLockedShip", this.scene);
      dark.diffuseColor = new Color3(0.06, 0.07, 0.1);
      dark.specularColor = new Color3(0.05, 0.06, 0.08);
      dark.emissiveColor = new Color3(0.1, 0.13, 0.19);
      dark.alpha = 0.6;
      dark.backFaceCulling = false;
      this.lockedMaterial = dark;
    }
    return this.lockedMaterial;
  }

  // --- fitting -----------------------------------------------------------------

  /** Swap one module on the ship in front of the pilot. */
  async fit(index: number, moduleId: string | null): Promise<void> {
    const staged = this.staged;
    if (!staged) return;
    const moduleIds = [...staged.moduleIds];
    moduleIds[index] = moduleId;
    staged.moduleIds = moduleIds;
    const rig = this.rig;
    if (!rig) return;
    this.idle = parkedModules(moduleIds);

    const socket = hardpointsOf(staged.ship)[index];
    if (!socket || !this.shows(index)) return;
    const token = (this.fitTokens.get(index) ?? 0) + 1;
    this.fitTokens.set(index, token);
    // The old module stays on until the new one can take its place.
    const module = moduleId ? this.configs.get<ModuleConfig>("module", moduleId) : null;
    const path = moduleModelPath(staged.ship, socket.kind, module);
    if (path) await this.assets.ensureModule(path);
    if (this.rig !== rig || this.fitTokens.get(index) !== token) return;
    void rig.setModule(index, moduleId);
    if (moduleId) this.dropOnto(index);
  }

  private dropOnto(index: number): void {
    const node = this.rig?.hardpointNode(index);
    if (!node) return;
    const rest = this.installs.get(index)?.rest ?? node.position.clone();
    // An engine slides on from behind.
    const from = this.isEngine(index) ? Vector3.Backward() : Vector3.Up();
    const up = Vector3.TransformNormal(from, node.computeWorldMatrix(true)).normalize();
    this.installs.set(index, { t: 0, rest, up });
  }

  private tickInstalls(dt: number): void {
    for (const [index, drop] of this.installs) {
      const node = this.rig?.hardpointNode(index);
      drop.t += dt / INSTALL_SEC;
      const left = Math.max(0, 1 - drop.t);
      node?.position.copyFrom(drop.rest).addInPlace(drop.up.scale(INSTALL_HEIGHT * left * left * left));
      if (drop.t >= 1) this.installs.delete(index);
    }
  }

  // --- the camera ----------------------------------------------------------------

  /** The part of the screen the ship is shown in. A close-up stays where it is: a phone resizes for its own bars. */
  setView(view: ViewportRect, aspect: number, covered: CoveredEdges): void {
    this.aspect = aspect;
    this.covered = covered;
    this.camera.setStageViewport(view);
    if (this.measure() && this.closeUpIndex === null) this.showWhole();
  }

  /** Look at all of the ship at once, without a move. */
  frame(): void {
    this.closeUpIndex = null;
    if (this.measure()) this.showWhole();
  }

  private showWhole(): void {
    this.move = null;
    this.focusGoal.copyFrom(this.wholeShip);
    this.focus.copyFrom(this.wholeShip);
    this.camera.stageAt(this.focus, this.overviewRadius, this.camera.camera.alpha, this.camera.camera.beta);
  }

  /** Size the bay and the camera's distances to the ship on show. False while there is none. */
  private measure(): boolean {
    const hull = this.hull;
    if (!hull) return false;
    hull.computeWorldMatrix(true);
    const bounds = hull.getBoundingInfo().boundingSphere;
    // Where the ship stands, not where a swap has slid it to.
    this.shipCentre.copyFrom(bounds.centerWorld).subtractInPlace(this.pivot.position);
    this.shipRadius = bounds.radiusWorld;
    this.rebuildBay(bounds.radius);

    // The ship's outline, from where the camera shows all of it.
    const ahead = new Vector3(
      -Math.cos(HANGAR_STAGE_ALPHA) * Math.sin(HANGAR_STAGE_BETA),
      -Math.cos(HANGAR_STAGE_BETA),
      -Math.sin(HANGAR_STAGE_ALPHA) * Math.sin(HANGAR_STAGE_BETA),
    );
    const right = Vector3.Cross(Vector3.Up(), ahead).normalize();
    const up = Vector3.Cross(ahead, right);
    const skin = hull.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const step = 3 * Math.max(1, Math.floor(skin.length / 3 / OUTLINE_POINTS));
    const outline: SeenPoint[] = [];
    const from = new Vector3();
    const see = (world: Vector3): SeenPoint => {
      world.subtractToRef(bounds.centerWorld, from);
      return { right: Vector3.Dot(from, right), up: Vector3.Dot(from, up), ahead: Vector3.Dot(from, ahead) };
    };
    for (let i = 0; i + 2 < skin.length; i += step) {
      Vector3.TransformCoordinatesFromFloatsToRef(skin[i]!, skin[i + 1]!, skin[i + 2]!, hull.getWorldMatrix(), from);
      outline.push(see(from));
    }
    // What stands on the mounts counts as well: on some ships the nose itself is a module.
    for (let i = 0; i < (this.staged?.moduleIds.length ?? 0); i++) {
      const node = this.rig?.hardpointNode(i);
      if (!node) continue;
      const reach = MODULE_REACH * node.scaling.x;
      const at = see(node.computeWorldMatrix(true).getTranslation());
      for (const side of [-reach, reach]) outline.push({ ...at, right: at.right + side }, { ...at, up: at.up + side });
    }
    const frame = frameShip(outline, this.camera.camera.fov, this.aspect, this.covered, this.shipRadius * OVERVIEW_NEAREST_RADII);
    this.overviewRadius = frame.radius;
    this.wholeShip.copyFrom(this.shipCentre).addInPlace(right.scale(frame.right)).addInPlace(up.scale(frame.up));
    this.limitZoom();
    return true;
  }

  /** The camera stops short of the ship's skin, and of the walls and towers: from behind them there is no ship. */
  private limitZoom(): void {
    this.camera.setStageRadiusRange(
      this.closeUpIndex === null ? this.shipRadius * NEAREST_SHIP_RADII : NEAREST_CLOSE_UP,
      Math.min(this.overviewRadius * 1.9, Math.max(this.overviewRadius, this.bayRadius * HANGAR_ROOM_REACH)),
    );
  }

  private isEngine(index: number | null): boolean {
    const ship = this.staged?.ship;
    const socket = ship && index !== null ? hardpointsOf(ship)[index] : undefined;
    return !!ship && !!socket && isEngineBay(ship, socket);
  }

  /** Whether what is in a slot can be seen on the ship: the mounts on its hull, and its engine. */
  shows(index: number): boolean {
    const ship = this.staged?.ship;
    return !!ship && (hardpointsOf(ship)[index]?.kind === "hardpoint" || this.isEngine(index));
  }

  /** Which slot the camera is at, or null while it shows the whole ship. */
  get closeUp(): number | null {
    return this.closeUpIndex;
  }

  /** Move in on one hardpoint or on the engine, or back out to the whole ship. */
  lookAt(index: number | null): void {
    const node = index === null ? null : this.rig?.hardpointNode(index);
    this.closeUpIndex = node ? index : null;
    if (!node) {
      // The zoom limit follows once the camera is back out there (see tickCamera).
      this.focusGoal.copyFrom(this.wholeShip);
      this.move = { radius: this.overviewRadius, alpha: HANGAR_STAGE_ALPHA, beta: HANGAR_STAGE_BETA };
      return;
    }
    this.limitZoom();
    const world = node.computeWorldMatrix(true);
    const at = world.getTranslation();
    if (this.isEngine(index)) {
      const { nozzles } = this.staged!.ship.render.exhaust!;
      const spread = Math.max(...nozzles.map(({ pos, radius }) =>
        Math.hypot(pos[0] - node.position.x, pos[1] - node.position.y, pos[2] - node.position.z) + radius * 1.6));
      this.focusGoal.copyFrom(at);
      const from = new Vector3(0.95, 0.42, -0.85).normalize();
      this.move = { radius: Math.max(ENGINE_NEAREST, spread * ENGINE_DISTANCE), alpha: Math.atan2(from.z, from.x), beta: Math.acos(from.y) };
      return;
    }
    // A little towards the middle of the ship, so the module is seen ON something.
    this.focusGoal.copyFrom(this.shipCentre).subtractInPlace(at);
    this.focusGoal.normalize().scaleInPlace(CLOSE_UP_LEAN).addInPlace(at);
    // From the side the hardpoint is on, in front of it and above it.
    const up = Vector3.TransformNormal(Vector3.Up(), world).normalize();
    const side = Math.abs(node.position.x) < 0.1 ? 0.45 : Math.sign(node.position.x);
    const from = new Vector3(up.x * 0.5 + side * 0.75, 0.62, 0.95).normalize();
    this.move = {
      radius: CLOSE_UP_DISTANCE * node.scaling.x,
      alpha: Math.atan2(from.z, from.x),
      beta: Math.acos(from.y),
    };
  }

  private tickCamera(dt: number): void {
    const camera = this.camera.camera;
    const share = 1 - Math.exp(-dt * CAMERA_GAIN);
    // The camera always turns around a point of the ship: a stray pan must not lose it.
    Vector3.LerpToRef(this.focus, this.focusGoal, share, this.focus);
    camera.target.copyFrom(this.focus);
    const move = this.move;
    if (!move) return;
    // The pilot's own hand wins over a move in progress.
    if (camera.inertialAlphaOffset !== 0 || camera.inertialBetaOffset !== 0 || camera.inertialRadiusOffset !== 0) {
      this.move = null;
      return;
    }
    const turn = Math.atan2(Math.sin(move.alpha - camera.alpha), Math.cos(move.alpha - camera.alpha));
    camera.alpha += turn * share;
    camera.beta += (move.beta - camera.beta) * share;
    camera.radius += (move.radius - camera.radius) * share;
    if (Math.abs(turn) < 0.002 && Math.abs(move.beta - camera.beta) < 0.002 && Math.abs(move.radius - camera.radius) < 0.01) {
      this.move = null;
      this.limitZoom();
    }
  }

  private readonly projected = new Vector3();

  /**
   * Where a hardpoint is on the stage, as a share of its width and height from
   * the top left. False when there is nothing there to point at.
   */
  project(index: number, out: { x: number; y: number }): boolean {
    const node = this.rig?.hardpointNode(index);
    if (!node) return false;
    Vector3.TransformCoordinatesToRef(node.getAbsolutePosition(), this.scene.getTransformMatrix(), this.projected);
    out.x = this.projected.x * 0.5 + 0.5;
    out.y = 0.5 - this.projected.y * 0.5;
    return this.projected.z > 0 && this.projected.z < 1;
  }

  // --- changing ship ---------------------------------------------------------------

  get sliding(): boolean {
    return this.slide !== null;
  }

  /**
   * Slide the ship out the way the arrow points away from and the next one in
   * behind it. `onSwap` runs while the bay is empty and must put the new ship in.
   *
   * The clock is the wall's, with a timer behind it: a tab that stops drawing must
   * still end up on the ship the pilot asked for.
   */
  startSlide(direction: -1 | 1, onSwap: () => void, onDone: () => void): void {
    if (this.slide) return;
    const distance = Math.max(4, this.shipRadius * SWAP_DISTANCE_RADII);
    this.slide = { direction, startedAtMs: performance.now(), distance, swapped: false, onSwap, onDone };
    this.slideGuard = setTimeout(() => this.settleSlide(), SWAP_DURATION_SEC * 1000 + SWAP_GUARD_SLACK_MS);
  }

  private tickSlide(): void {
    const slide = this.slide;
    if (!slide) return;
    const elapsed = Math.max(0, (performance.now() - slide.startedAtMs) / 1000);
    const frame = swapFrame(elapsed, slide.direction, slide.distance, SWAP_DURATION_SEC);
    // Along the camera's right, so "out to the left" is left from wherever it is seen.
    const right = this.camera.camera.getDirection(Vector3.Right());
    right.y = 0;
    if (right.lengthSquared() > 1e-6) right.normalize();
    else right.set(1, 0, 0);
    this.pivot.position.set(right.x * frame.offset, 0, right.z * frame.offset);
    if (frame.swapped && !slide.swapped) {
      slide.swapped = true;
      slide.onSwap();
    }
    this.fade(frame.visibility);
    if (frame.done) this.settleSlide();
  }

  private settleSlide(): void {
    const slide = this.slide;
    this.abandonSlide();
    if (!slide) return;
    if (!slide.swapped) slide.onSwap();
    slide.onDone();
  }

  /** Drop a change of ship wherever it got to. */
  abandonSlide(): void {
    if (this.slideGuard !== null) clearTimeout(this.slideGuard);
    this.slideGuard = null;
    this.slide = null;
    this.pivot.position.setAll(0);
    this.fade(1);
  }

  private fade(visibility: number): void {
    if (this.hull) this.hull.visibility = visibility;
    if (this.staged?.locked && this.gear) this.gear.visibility = visibility;
  }

  // --- every frame -------------------------------------------------------------------

  private tick(): void {
    const dtMs = this.scene.getEngine().getDeltaTime();
    const dt = Math.min(0.1, dtMs / 1000);
    this.tickCamera(dt);
    this.tickSlide();
    this.tickInstalls(dt);
    if (!this.rig) return;
    // The faintest drift, so the engines and lamps read a ship that is switched on.
    this.clock += dt;
    this.idleBefore.pos.x = this.idleNow.pos.x;
    this.idleNow.pos.x = Math.sin(this.clock * 0.6) * 0.35;
    this.idleNow.modules = this.idle;
    this.idleBefore.modules = this.idle;
    this.rig.updateModules(this.idle, null, dtMs);
    this.rig.updateEmitters(this.idleNow, this.idleBefore, performance.now());
    this.testFire.throttle = this.closeUpIndex !== null && this.isEngine(this.closeUpIndex) && this.staged?.moduleIds[this.closeUpIndex] ? ENGINE_TEST_THROTTLE : 0;
    this.rig.updatePlumes(this.testFire, undefined, dtMs);
  }
}

/** Every fitted module, switched on: what the pilot sees is the ship ready to go. */
function parkedModules(moduleIds: readonly (string | null)[]): ModuleSnapshot[] {
  return moduleIds.flatMap((moduleId, hardpointIndex) =>
    moduleId === null
      ? []
      : [{ moduleId, hardpointIndex, state: "active" as const, energy: 0, energyCapacity: 0, stateTimer: 0, cycleTimer: 0, channeling: false, shieldPool: 0 }],
  );
}

function parkedShip(): ShipSnapshot {
  return {
    id: -1,
    team: 0,
    pos: { x: 0, y: 0, z: 0 },
    heading: 0,
    pitch: 0,
    up: { x: 0, y: 1, z: 0 },
    hull: 1,
    hullMax: 1,
    targetId: null,
    throttle: 0,
    lockProgress: 0,
    locked: false,
    modules: [],
  };
}
