import "@fontsource/orbitron/400.css";
import "@fontsource/orbitron/600.css";
import "@fontsource/orbitron/700.css";
import "@fontsource/rajdhani/400.css";
import "@fontsource/rajdhani/500.css";
import "@fontsource/rajdhani/600.css";
// The loadout deck's type system (owner 2026-08-22): Titillium Web for headings
// and buttons, IBM Plex Mono for codes, labels and numbers. Bundled through
// @fontsource like the two above rather than fetched from Google — this game
// makes no webfont request at runtime, and a hangar that waited on one would
// draw its whole panel in the fallback stack first.
// LATIN subsets only for the mono: IBM Plex Mono ships Cyrillic, Greek and
// Vietnamese cuts too, and the PWA PRECACHES every asset the build emits — so
// the full family would put ~1MB of faces nothing on this screen can render
// into the offline bundle. Titillium Web ships latin + latin-ext and is taken
// whole.
import "@fontsource/titillium-web/400.css";
import "@fontsource/titillium-web/600.css";
import "@fontsource/titillium-web/700.css";
// Damage numbers only: the flared, bookish figures role-playing games are read by.
import "@fontsource/philosopher/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-ext-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import {
  Engine,
  EngineFactory,
  Scene,
  Color4,
  Matrix,
  TransformNode,
  Vector3,
  Viewport,
  type Camera,
  type DeepImmutable,
} from "@babylonjs/core";
import {
  campaignOf,
  arenaChoicesOf,
  createLogger,
  ConfigService,
  GameLoop,
  EventBus,
  pickArena,
  type ConfigEvents,
  type GamemodeConfig,
  type TutorialConfig,
  type TuningConfig,
  type ThemeConfig,
  type FrameAttitude,
  playerShips,
  type QualityConfig,
  type ArenaConfig,
  interpolateFrame,
  teamSizeOf,
  qualityTierRank,
  BASICS_TUTORIAL_ID,
  isMission,
  arenaSchema,
  type EntityId,
  type ShipConfig,
} from "@space-arena/shared";
import { wireContentHotReload } from "./core/contentHotReload.js";
import { loadContentJson } from "./core/contentLoader.js";
import { recoverFromStaleContentPack } from "./core/contentRecovery.js";
import { designTokenCssVars } from "./game/themeTokens.js";
import { createUpdateGate } from "./core/swUpdate.js";
import { installTouchGuards } from "./core/touchGuards.js";
import { preloadArenaModels, preloadMatchModels, preloadShipModels, type MatchPreload } from "./core/assetPreload.js";
import { AssetRegistry } from "./core/AssetRegistry.js";
import { createBootAssetRegistry } from "./core/bootAssets.js";
import { MenuDiorama } from "./game/screens/MenuDiorama.js";
import { ModelLoadQueue } from "./core/modelLoadQueue.js";
import { QualityManager, readWebglRenderer } from "./core/QualityManager.js";
import { engineAntialiasForProbe, probeDevice, QUALITY_STORAGE_KEY } from "./core/qualityTier.js";
import {
  armBlackCanvasGuard,
  armRenderHeartbeat,
  AUTO_FALLBACK_KEY,
  AUTO_SAFE_QUALITY_KEY,
  type BlackKind,
} from "./core/webgpuBlackGuard.js";
import { buildId, composeDiagLine, diagEnabled, mountDiagStrip, type DiagStrip } from "./core/diagStrip.js";
import {
  auditContext,
  setContextAudit,
  watchContext,
  webgpuAdapterUsable,
  type ContextAudit,
} from "./core/contextAudit.js";
import { nukeToKnownGood, NUKED_KEY } from "./core/knownGoodReset.js";
import { SceneBuilder } from "./core/SceneBuilder.js";
import { AuthService } from "./core/AuthService.js";
import {
  looksLikeServerUnreachable,
  SERVER_OFFLINE_MESSAGE,
  ServerHealthState,
} from "./core/serverHealth.js";
import { TelemetryClient } from "./core/TelemetryClient.js";
import { TacticalCamera } from "./game/TacticalCamera.js";
import { KillCam } from "./game/killCam.js";
import { LaunchCinematic } from "./game/launchCinematic.js";
import { MatchFilm } from "./game/matchFilm.js";
import { GameSession, resolvePlayerShipId } from "./game/GameSession.js";
import { findShip } from "./game/snapshotLookup.js";
import { ViewManager } from "./game/EntityView.js";
import { Hud } from "./game/hud/Hud.js";
import { Lobby, type LobbyChoice } from "./game/screens/Lobby.js";
import { BootScreen } from "./game/screens/BootScreen.js";
import { AuthScreen } from "./game/screens/AuthScreen.js";
import type { Hangar } from "./game/screens/Hangar.js";
import { loadHangarSelection } from "./game/hangarSelection.js";
import { allHangarShipJobs } from "./game/hangarAssetPreload.js";
import { ShopScreen } from "./game/screens/ShopScreen.js";
import type { ShopTab } from "./game/shopModel.js";
import { createSessionOwnership } from "./game/sessionOwnership.js";
import { runTeardown } from "./game/matchTeardown.js";
import { TutorialDirector, type TutorialHost } from "./game/tutorial/TutorialDirector.js";
import { TutorialOverlay, showTutorialToast } from "./game/tutorial/TutorialOverlay.js";
import type { MissionStage } from "./game/solo/MissionStage.js";
import { markMissionCompleted, markTutorialCompleted } from "./game/tutorial/tutorialProgress.js";
import { SettingsScreen } from "./game/screens/SettingsScreen.js";
import { FullscreenPrompt } from "./game/screens/FullscreenPrompt.js";
import { loadingRoster, MatchLoadingScreen } from "./game/screens/MatchLoadingScreen.js";
import {
  defaultRendererPreference,
  parseRenderer,
  UserSettingsStore,
  type UserSettings,
} from "./core/userSettings.js";
import { NetClient } from "./net/NetClient.js";
import { CONNECTION_LOST_MESSAGE, NetGameSession } from "./net/NetGameSession.js";
import { orderRejectionText } from "./net/orderRejection.js";
import { waitForMatchStart } from "./net/matchStart.js";
import { NetDebugOverlay } from "./net/NetDebugOverlay.js";
import { BotDebugOverlay } from "./game/BotDebugOverlay.js";
import { AudioManager } from "./audio/AudioManager.js";
import { MusicController } from "./audio/MusicController.js";
import { AudioFeedback } from "./audio/AudioFeedback.js";
import { audioSettingsOf, spatialize } from "./audio/soundIds.js";
import { ScreenShake } from "./game/juice/ScreenShake.js";
import type { FlightHudBinding } from "./game/hud/FlightControls.js";
import type { Direction } from "./game/hud/flightInput.js";
import { learnKeyboard } from "./game/hud/flightInput.js";
import { trackInputMode } from "./game/hud/inputMode.js";
import type { CameraAxes } from "./game/hud/MouseAim.js";
import type { CameraView, ProjectedPoint } from "./game/hud/flightHudLayout.js";
import { mvpPresentationSettings } from "./game/hud/matchPresentation.js";

const log = createLogger("Client");

/** Scratch frame for the per-render-frame chase-camera interpolation — no allocation. */
const chaseFrameScratch: FrameAttitude = { heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 } };

/**
 * Arena rendered before any match resolves one (boot/menu backdrop) and for a
 * gamemode that declares no `defaultArena`. The ONLY arena id literal in the
 * client — every in-match consumer routes through the session's resolved id.
 */
const FALLBACK_ARENA_ID = "arena.ring-nebula";

/**
 * The one case the precached app shell cannot rescue: installed to the home
 * screen, opened with no network, and the content pack was never cached. The
 * shell boots, `ConfigService.load()` comes back empty, and every screen below
 * would render blank — so hand over to the precached offline page instead
 * (ROADMAP §11 6.5). Online failures fall through to the normal error path,
 * because a redirect would hide a real bug.
 */
function redirectToOfflinePageIfNeeded(): boolean {
  const offlinePage = `${import.meta.env.BASE_URL}offline.html`;
  if (navigator.onLine || import.meta.env.DEV || location.pathname === offlinePage) return false;
  log.warn("offline with no cached content pack — showing the offline page");
  location.replace(offlinePage);
  return true;
}

/**
 * Everything that lives for exactly one match: the authoritative
 * session, its dynamic views/input, and the HUD. Rebuilt from scratch on
 * "Play again" (§6 1.9) so there's no cross-match state to reset by hand —
 * `dispose()` tears every piece down and the render loop picks up the freshly
 * created replacement on its next tick.
 */
interface MatchRuntime {
  session: GameSession;
  viewManager: ViewManager;
  hud: Hud;
  /** Sim events → synthesized SFX (§10 5.7). */
  audioFeedback: AudioFeedback;
  /** Sim events → additive camera micro-shake (§10 5.7). */
  screenShake: ScreenShake;
  /** Hangar spawn establishing shot, while the sim is flying the local hull. */
  launchCinematic: LaunchCinematic;
  killCam: KillCam;
  matchFilm: MatchFilm;
  netOverlay: NetDebugOverlay | null;
  botOverlay: BotDebugOverlay | null;
  dispose(): void;
}

async function bootstrap(boot: BootScreen | null): Promise<void> {
  // Asked FIRST, over the publisher card, while the content pack loads behind
  // it — so the answer is given during a wait the player was having anyway, and
  // the title screen is never interrupted by a dialog. The Fullscreen API needs
  // a user gesture, so this panel's button IS the gesture; the page cannot
  // simply requestFullscreen() on load.
  const fullscreenOffer = FullscreenPrompt.maybeShow();

  const canvas = document.getElementById("renderCanvas") as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error("#renderCanvas not found");
  }
  const hudRootMaybe = document.getElementById("hud") as HTMLDivElement | null;
  if (!hudRootMaybe) {
    throw new Error("#hud not found");
  }
  const hudRoot: HTMLDivElement = hudRootMaybe;

  // --- Config pipeline ---
  const bus = new EventBus<ConfigEvents>();
  const configService = new ConfigService(loadContentJson, bus);
  boot?.begin("content");
  const loadResult = await configService.load("manifest.json");
  if (loadResult.ok) {
    log.info("content loaded", loadResult.counts);
    const total = Object.values(loadResult.counts).reduce((sum, n) => sum + n, 0);
    boot?.settle("content", "ok", `${total} configs`);
  } else {
    log.error(`content load failed (${loadResult.errors.length} problem(s)):`);
    for (const e of loadResult.errors) {
      log.error(`  ${e.file} → ${e.path}: ${e.message}`);
    }
    boot?.settle("content", "fail", `${loadResult.errors.length} problem(s) — see console`);
    if (redirectToOfflinePageIfNeeded()) return;
    // A pack this client cannot parse usually means the deploy moved on and
    // THIS page is the stale half of the pairing (contentRecovery.ts). Reload
    // into the new version rather than boot a menu with no valid ships in it.
    if (await recoverFromStaleContentPack()) return;
  }
  wireContentHotReload(configService);

  // Design tokens belong to the DOCUMENT, not to any one widget. Scoping them
  // to a component root left every screen that attaches elsewhere — the launch
  // fullscreen prompt above all — resolving var(--sa-*) to nothing, which
  // invalidates the whole declaration and drops text to inherited near-black.
  // Publishing once on :root is what makes the system actually shared.
  const publishDesignTokens = (): void => {
    const vars = designTokenCssVars(configService.get<ThemeConfig>("theme", "theme.default"));
    for (const [prop, value] of Object.entries(vars)) {
      document.documentElement.style.setProperty(prop, value);
    }
  };
  publishDesignTokens();
  bus.on("configChanged", publishDesignTokens);
  boot?.begin("interface");

  // Reachability starts now and is awaited at its own boot stage below, while
  // the engine and menu interface are prepared independently.
  const serverHealth = new ServerHealthState();
  const healthProbe = serverHealth.refresh();

  // --- Auth (§8 3.3): restore any existing session, concurrently. ---
  //
  // Restoring is a NETWORK round trip for anyone who has been here before
  // (`/api/auth/me`, plus a refresh + retry on an expired 15-minute access
  // token, or a guest issue when only the guest token survived), and awaiting it
  // here used to hold the engine, the scene and every menu screen hostage to it.
  // None of that construction needs to know who the player is, so the wait moves
  // down to the join point below — the same shape the health probe above uses.
  const authService = new AuthService();
  const authRestored = authService.restore();

  // An explicit URL or saved backend always wins. Safari's no-preference
  // default is WebGPU, while other browsers retain the conservative WebGL2
  // default. A missing adapter or an engine-init failure must never prevent
  // Safari from reaching the game.
  const rendererPref =
    parseRenderer(new URLSearchParams(window.location.search).get("renderer")) ??
    parseRenderer(localStorage.getItem("spacearena.renderer")) ??
    defaultRendererPreference(window.navigator);
  const startupWebglRenderer = readWebglRenderer();
  const startupNavigator = window.navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: { mobile?: boolean };
  };
  const startupProbe = probeDevice({
    hardwareConcurrency: startupNavigator.hardwareConcurrency,
    deviceMemory: startupNavigator.deviceMemory,
    userAgent: startupNavigator.userAgent,
    userAgentData: startupNavigator.userAgentData,
    maxTouchPoints: startupNavigator.maxTouchPoints,
    webglRenderer: startupWebglRenderer,
  });
  // Tile/mobile-class GPUs avoid the extra multisampled color/depth bandwidth.
  // Desktop keeps the existing antialiasing path unchanged.
  const webglAntialias = engineAntialiasForProbe(startupProbe);
  let actualRenderer = rendererPref;
  let engine: Engine;
  // `adaptToDeviceRatio` has to be a CONSTRUCTOR argument: Babylon seeds
  // `_hardwareScalingLevel` in the constructor, so assigning the flag afterwards
  // (as this did) never re-seeds it, and `resize()` then mutates the level
  // QualityManager believes it owns.
  const newWebglEngine = (): Engine => new Engine(canvas, webglAntialias, undefined, true);
  if (rendererPref === "webgpu") {
    // `CreateAsync(canvas, {})` resolved happily on a FALLBACK or software
    // adapter, so the catch below never fired and `actualRenderer` stayed
    // "webgpu" on a device with no GPU behind it. Ask first, and refuse.
    const adapter = await webgpuAdapterUsable();
    if (!adapter.usable) {
      log.warn("WebGPU refused; falling back to WebGL", { why: adapter.why });
      actualRenderer = "webgl";
      engine = newWebglEngine();
    } else {
      try {
        engine = (await EngineFactory.CreateAsync(canvas, {
          antialias: webglAntialias,
          adaptToDeviceRatio: true,
        })) as Engine;
      } catch (error) {
        log.warn("WebGPU engine creation failed; falling back to WebGL", { error });
        actualRenderer = "webgl";
        engine = newWebglEngine();
      }
    }
  } else {
    engine = newWebglEngine();
  }
  log.info("engine created", {
    build: buildId(),
    requestedRenderer: rendererPref,
    renderer: actualRenderer,
    cls: engine.getClassName(),
  });

  // ---- self-diagnosis, armed HERE and not later ------------------------------
  // Roughly 1,400 lines of awaited boot work — a network health probe, a
  // user-dismissable fullscreen prompt, diorama warm-up, boot-screen dismissal —
  // sit between this line and the render loop. Nothing that fails inside that
  // window could report anything at all before today.
  const contextAudit: ContextAudit = auditContext(engine, startupWebglRenderer);
  // Published so the scene builders can degrade themselves without every screen
  // in between having to thread it through.
  setContextAudit(contextAudit);
  // Named `let` so the escalation closure below can reach it before it exists.
  let diag: DiagStrip | null = null;
  let onBlackVerdict: (reason: string, kind: BlackKind) => void = (reason, kind) => {
    log.error(`black-canvas verdict before the policy was ready: ${kind} (${reason})`);
  };
  const heartbeat = armRenderHeartbeat((reason, kind) => onBlackVerdict(reason, kind));
  const contextWatch = watchContext(engine, (reason) => onBlackVerdict(reason, "stalled"));

  // Both are populated hundreds of lines below; the strip and the guard status
  // read them through closures, so they only have to exist by the time a probe
  // actually runs.
  let sceneForDiag: Scene | null = null;
  let blackGuard: { status: () => string; rearm: () => void } | null = null;

  // Built unconditionally: the strip itself is opt-in (`?diag=1`), but the
  // escalation banner quotes this exact line on a black verdict either way.
  const diagSources = {
    engine,
    canvas,
    requestedRenderer: rendererPref,
    actualRenderer,
    gpu: startupWebglRenderer,
    frames: () => heartbeat.frames(),
    scene: () => (sceneForDiag ? { meshes: sceneForDiag.meshes.length, active: sceneForDiag.getActiveMeshes().length } : null),
    guard: () => blackGuard?.status() ?? "pre-scene",
    extra: () =>
      `fx-err ${contextWatch.effectErrors()}${contextWatch.contextLost() ? " CONTEXT-LOST" : ""}` +
      (contextAudit.degraded ? ` DEGRADED(${contextAudit.reasons.join(",")})` : ""),
  };
  if (diagEnabled()) diag = mountDiagStrip(diagSources);
  (window as Window & { __SA_BUILD__?: string }).__SA_BUILD__ = buildId();

  // Render quality (§10 5.6). The tier owns the DPR cap and the hardware
  // scaling level that used to be hardcoded here: device probe picks the
  // starting tier, `sa.quality` in localStorage overrides it, and measured FPS
  // may adjust it once in the first seconds of a match.
  // (`adaptToDeviceRatio` is a constructor argument now — see the engine
  // construction above. Assigning it here never re-seeded the scaling level.)
  //
  // A degraded context does not get a warning, it gets a configuration it can
  // actually draw: the low tier drops the GlowLayer, and `contextAudit` also
  // tells HangarBay to skip the shadow generator and clamp its light rig.
  if (contextAudit.degraded) {
    try {
      if (localStorage.getItem(QUALITY_STORAGE_KEY) === null) {
        localStorage.setItem(QUALITY_STORAGE_KEY, "low");
        log.warn("degraded graphics context — forcing the low quality tier", { reasons: contextAudit.reasons });
      }
    } catch (error) {
      log.warn("could not persist the degraded-context quality tier", { error });
    }
  }
  const quality = new QualityManager(configService, engine, {
    bus,
    navigator: window.navigator,
    devicePixelRatio: window.devicePixelRatio || 1,
    webglRenderer: startupWebglRenderer,
  });

  // Anonymous per-match perf telemetry (§11 6.8). Constructed once per page
  // load so its session handle covers the whole visit; silent in dev builds
  // unless VITE_SPACE_ARENA_TELEMETRY=1.
  const telemetry = new TelemetryClient();

  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.02, 0.03, 0.05, 1);
  // The heartbeat was armed back at engine creation with no scene to watch;
  // this is where it gets its clock. The diagnostic strip picks the scene up
  // through the same reference.
  sceneForDiag = scene;
  heartbeat.attach(scene);

  // Audio (§10 5.7). One manager for the whole app: it stays silent (and never
  // even constructs an AudioContext) until the first user gesture, and does no
  // work at all while muted. Volumes come from localStorage
  // (`sa.volume.master`/`sa.volume.sfx`) with the theme supplying the defaults.
  const initialAudioSettings = audioSettingsOf(configService.get<ThemeConfig>("theme", "theme.default"));
  const audio = new AudioManager({ settings: initialAudioSettings });
  const music = new MusicController(audio, initialAudioSettings.music);
  audio.attachUnlock();
  music.setScreen("boot");

  // Player settings (§10 5.8). One store owns the localStorage overrides; the
  // apply pass below is the ONLY place that turns a setting into behaviour, so
  // the settings screen never has to know about the engine, the audio graph or
  // the camera rig. Volume defaults come from whatever the AudioManager already
  // resolved (stored value, else the theme's default).
  const userSettings = new UserSettingsStore(undefined, {
    masterVolume: audio.masterVolume,
    sfxVolume: audio.sfxVolume,
    musicVolume: audio.musicVolume,
  });

  // One registry is shared by matches and menu previews, but cold boot only
  // creates the cache. No ensureModel call (and therefore no GLB fetch) occurs.
  const preloadAssets = createBootAssetRegistry(scene);

  // --- Static arena (0.6/0.7/0.8): bounds/skybox/ground/lighting/spawns only ---
  //
  // ONE resolved arena id drives the scene and the minimap. The sim resolves the
  // real arena from the gamemode/join options, so every consumer here reads
  // `session.arenaId` through `setArena` once a match starts (FLIGHT.md §6) —
  // hardcoding an id in either split the client's view of the arena from the sim's.
  const sceneBuilder = new SceneBuilder(scene, configService, bus, quality.current);
  let currentArenaId: string | null = null;
  /** The mode it is played in, which can make the arena larger than its map. */
  let currentModeId: string | null = null;
  /**
   * Arena the SceneBuilder currently shows — lets stale-only rebuilds no-op.
   * Declared HERE, beside `currentArenaId` and above `setArena` which writes
   * it: it used to live ~1,500 lines down with the editor state, and the
   * hoisted `setArena` running before that `let` executed was a temporal-dead-
   * zone ReferenceError that hung the tutorial on its loading screen forever
   * (playtest 2026-08-24).
   */
  let stagedArenaId: string | null = null;
  let stagedModeId: string | null = null;
  const stageArena = (arenaId: string, modeId: string | null): void => {
    if (arenaId === stagedArenaId && modeId === stagedModeId) return;
    stagedArenaId = arenaId;
    stagedModeId = modeId;
    sceneBuilder.buildArena(arenaId, modeId);
  };
  bus.on("config:changed", (evt) => {
    // Authoring a rock model in the dev editor should not need a page reload.
    if (evt.type === "arena" || evt.type === "asteroid") {
      if (currentArenaId) void preloadArenaModels(preloadAssets, configService, currentArenaId);
    }
  });

  // One subscription fans the active tier out to every consumer.
  const applyHullLevels = (cfg: QualityConfig): void => AssetRegistry.setSkippedHullLevels(scene, cfg.scene.ships?.skipLevels ?? 0);
  applyHullLevels(quality.current);
  quality.onChange((cfg) => {
    applyHullLevels(cfg);
    sceneBuilder.setQuality(cfg);
    runtime?.viewManager.setQuality(cfg);
    // Ship hull LODs are applied once at preload time (§below), so a tier
    // change mid-match — most commonly an auto-tier demote on a struggling
    // mobile client — would otherwise leave every remote hull's LOD switch
    // distances biased for the tier the match STARTED in. Re-apply is cheap:
    // every hull this match could render was already requested by
    // `preloadMatchModels`, so `ensureModel` resolves cached masters with no
    // re-fetch and `applyModelLods` just clears and re-clones the LOD levels.
    // Gated on `runtime` (mirroring the line above) so a quality change in the
    // main menu never kicks off a full-roster hull download.
    if (runtime) void preloadShipModels(preloadAssets, configService, cfg.scene.ships?.lodBias);
  });

  const tacticalCamera = new TacticalCamera(scene, canvas, configService, bus);

  /**
   * Point the scene at the arena a starting match resolved, and STAGE it. The
   * rebuild is a no-op when neither it nor the mode changed (the common case), so
   * a rematch on the same arena never pays for one — but the staging is not, because
   * `endMatch` takes the arena back down on the way to the menu and a rematch
   * has to put it back up.
   */
  function setArena(arenaId: string, modeId: string): void {
    // Before the early-out below: a rematch on the SAME arena still needs its
    // statics re-enabled after the last match's teardown hid them.
    sceneBuilder.setVisible(true);
    currentModeId = modeId;
    stageArena(arenaId, modeId);
    if (arenaId === currentArenaId) return;
    currentArenaId = arenaId;
    void preloadArenaModels(preloadAssets, configService, currentArenaId);
  }

  // Camera follows a lightweight node tracking the (moving) player ship
  // position. Persists across "Play again" resets — only its target position
  // is re-snapped.
  const playerFollow = new TransformNode("playerFollow", scene);
  tacticalCamera.follow(playerFollow);

  // --- Flight HUD ↔ 3D bridge (FLIGHT.md §4) ---
  //
  // The HUD is pure DOM and knows nothing about Babylon; these two callbacks are
  // the entire surface between them. Both run once per frame, so everything here
  // is scratch-allocated once and mutated in place.
  const projectIdentity = Matrix.Identity();
  // A unit viewport makes `Vector3.ProjectToRef` return normalized 0..1 screen
  // coordinates, which we scale by the canvas's CSS size. Projecting into the
  // RENDER buffer instead would be wrong by the quality tier's hardware-scaling
  // factor — the HUD lives in CSS pixels.
  const projectViewport = new Viewport(0, 0, 1, 1);
  const projectWorld = new Vector3();
  const projectResult = new Vector3();
  // The canvas's CSS size, read from the DOM only when it can actually have
  // changed (see the ResizeObserver at the bottom of this function).
  //
  // `clientWidth`/`clientHeight` are forced-layout reads, and `project()` runs
  // per HUD marker: the flight HUD interleaves a dozen-plus of them with the
  // style writes the off-screen arrows make in the same pass, so every read
  // flushed a layout the previous write had just invalidated. The value is
  // identical for every marker in a frame — it is a property of the canvas, not
  // of the point being projected — so caching it removes the thrash outright.
  let canvasCssW = 0;
  let canvasCssH = 0;
  const refreshCanvasCssSize = (): void => {
    canvasCssW = canvas.clientWidth;
    canvasCssH = canvas.clientHeight;
  };
  const copyDirection = (camera: Camera, axis: DeepImmutable<Vector3>, out: Direction): void => {
    camera.getDirectionToRef(axis, projectWorld);
    out.x = projectWorld.x;
    out.y = projectWorld.y;
    out.z = projectWorld.z;
  };
  const flightBinding: FlightHudBinding = {
    inputSurface: canvas,
    project(x: number, y: number, z: number, out: ProjectedPoint): boolean {
      // Unchanged meaning, cached source: a canvas with no layout yet (hidden
      // tab, display:none) still refuses to place markers until it has one.
      if (canvasCssW <= 0 || canvasCssH <= 0) return false;
      // The HUD updates BEFORE `scene.render()` each frame, so on the very first
      // frame of a match the scene has never computed a view matrix — every later
      // frame reuses the previous one, which is a frame of lag nobody can see.
      // Babylon hands back an undefined matrix in that window, and a HUD marker
      // is not worth a crash.
      const viewMatrix = scene.getViewMatrix() as Matrix | undefined;
      if (!viewMatrix) return false;
      projectWorld.set(x, y, z);
      // Depth first: `Project` divides by w, so a point behind the camera comes
      // back MIRRORED through the screen centre rather than absent. Babylon is
      // left-handed by default, so view-space +z is in front of the camera.
      //
      // The mirroring is reported, not rejected (BUBBLE.md §C): the off-screen
      // arrows undo it to recover the true bearing, which is the only way to
      // point at an enemy dead astern. Only the degenerate band right at the
      // camera plane, where the divide blows up, is refused outright.
      Vector3.TransformCoordinatesToRef(projectWorld, viewMatrix, projectResult);
      const viewZ = projectResult.z;
      if (Math.abs(viewZ) <= 0.01) return false;
      out.behind = viewZ < 0;
      Vector3.ProjectToRef(projectWorld, projectIdentity, scene.getTransformMatrix(), projectViewport, projectResult);
      out.x = projectResult.x * canvasCssW;
      out.y = projectResult.y * canvasCssH;
      return true;
    },
    cameraView(out: CameraView): void {
      out.fovRad = tacticalCamera.camera.fov;
      out.betaRad = tacticalCamera.camera.beta;
    },
    cameraAxes(out: CameraAxes): void {
      const { camera } = tacticalCamera;
      copyDirection(camera, Vector3.RightReadOnly, out.right);
      copyDirection(camera, Vector3.UpReadOnly, out.up);
      copyDirection(camera, Vector3.LeftHandedForwardReadOnly, out.forward);
      out.tanY = Math.tan(camera.fov / 2);
      out.tanX = canvasCssH > 0 ? (out.tanY * canvasCssW) / canvasCssH : out.tanY;
    },
  };

  /**
   * The MVP hero shot shares the screen with the results panel, which sits at
   * the BOTTOM in portrait and on the RIGHT in landscape. Lift or slide the
   * staged hull by the authored share of the frame so it centres in the space
   * the panel leaves, rather than hiding behind it (owner 2026-08-06).
   */
  const MVP_PORTRAIT_LIFT = 0.15;
  const MVP_LANDSCAPE_SHIFT = 0.2;
  let mvpStaged = false;
  function applyMvpStageOffset(): void {
    // Render dimensions rather than the canvas element: same source the camera
    // derives its aspect from, and valid inside this hoisted helper.
    const landscape = engine.getRenderWidth() > engine.getRenderHeight();
    tacticalCamera.setStageScreenOffset(
      landscape ? -MVP_LANDSCAPE_SHIFT : 0,
      landscape ? 0 : MVP_PORTRAIT_LIFT,
    );
  }

  function createMatchRuntime(session: GameSession): MatchRuntime {
    audio.preload();
    // The pilot's ears: the local hull while it lives, the chase rig's follow
    // point once it doesn't (death, respawn gap), facing where the camera does.
    // The kill cam hears what it sees.
    const listenerPosition = (): { x: number; y: number; z: number } =>
      (runtime?.matchFilm.filming ? tacticalCamera.camera.globalPosition : findShip(session.curSnapshot, session.playerId)?.pos)
      ?? (runtime?.killCam.filming ? tacticalCamera.camera.globalPosition : playerFollow.position);
    const listenerRight = (): Vector3 | null => scene.activeCamera?.getDirection(Vector3.RightReadOnly) ?? null;
    const viewManager = new ViewManager(
      scene,
      configService,
      (id) => session.shipConfigIdFor(id),
      quality.current,
      // Explosion sounds are picked from the effect config the view layer
      // already resolved per ship class — one variant lookup, visual + audio.
      {
        playSound: (id, volume = 1, at) => {
          const space = at && spatialize(at, listenerPosition(), listenerRight());
          // The muffling filter leaves a blast's low end alone, so distance has to
          // take level off as well or a far explosion is as loud as a near one.
          audio.play(id, volume * (1 - 0.6 * (space?.muffle ?? 0)), space);
        },
        playerId: session.playerId,
        isStructure: (id) => session.structures.has(id),
        carriers: session.sim.world.carrierRules,
      },
    );
    const offline = !(session instanceof NetGameSession);
    const hud = new Hud(
      hudRoot,
      configService,
      bus,
      session,
      session.playerId,
      {
        // "Play again" rebuilds the same kind of match from scratch (§6 1.9):
        // no cross-match state survives, so a rematch is a fresh runtime.
        onPlayAgain: () => {
          const again = lastChoice ?? { kind: "online" as const, gamemode: "gamemode.practice-bots-1v1" };
          endMatch();
          void launchChoice(again);
        },
        onMenu: () => {
          log.info("match over — returning to lobby");
          returnToLobby(endMatch);
        },
        onMvp: (entityId) => {
          runtime?.killCam.stop();
          // Keep the beauty shot in open space. Lunar terrain reaches several
          // units above floorY and large hulls render at authored multi-x scale;
          // eighteen units clears both while retaining the arena backdrop.
          const heroCenter = new Vector3(0, 18, 0);
          tacticalCamera.setChaseMode(false);
          tacticalCamera.setHangarMode(true);
          tacticalCamera.resetStageOrbit(heroCenter);
          mvpStaged = true;
          applyMvpStageOffset();
          tacticalCamera.beginMvpOrbit(mvpPresentationSettings(
            configService.get<ThemeConfig>("theme", "theme.default"),
          ).orbitDegreesPerSecond);
          viewManager.setMvpCenter(heroCenter);
          viewManager.showMvp(entityId);
        },
        onSettings: () => openSettings("match"),
      },
      { offline, flight: flightBinding, playSound: (id) => void audio.play(id) },
    );

    // Online sessions: rejection toasts + DEV net telemetry overlay (F9).
    let netOverlay: NetDebugOverlay | null = null;
    if (session instanceof NetGameSession) {
      session.onOrderRejected = (reason, kind) => {
        const text = orderRejectionText(reason, kind);
        if (text) hud.showToast(text);
      };
      session.onConnection = (state) => {
        hud.setReconnecting(state === "reconnecting");
        if (state === "connected") hud.showToast("Reconnected");
        // The room also closes on purpose, a few seconds after the match ends —
        // by then the results screen is up and needs nothing from it.
        else if (state === "closed" && session.rosterSnapshot.phase !== "ended") abandonLostMatch();
      };
      session.onMatchRewards = (rewards) => hud.showMatchRewards(rewards);
      if (import.meta.env.DEV) netOverlay = new NetDebugOverlay(session);
    }

    // Offline Tutorial bots: DEV-only Behavior Editor overlay (5.3) —
    // per-bot utility/behaviour cards plus move-point and LoS lines (F8).
    const botOverlay =
      import.meta.env.DEV && session.bots.size > 0 ? new BotDebugOverlay(scene, session) : null;

    const initial = findShip(session.curSnapshot, session.playerId);
    if (initial) playerFollow.position.set(initial.pos.x, initial.pos.y, initial.pos.z);
    // Re-arm the follow rig: the Hangar's orbit mode (and the editor's) drop the
    // follow target, and 5.8 lets a player reach the Hangar straight from the
    // results screen — without this a post-Hangar match left the camera parked.
    tacticalCamera.follow(playerFollow);
    tacticalCamera.camera.target.copyFrom(playerFollow.position);
    tacticalCamera.camera.setTarget(tacticalCamera.camera.target);
    // In-match view IS the chase rig (FLIGHT.md §3). Enabled AFTER the setTarget
    // above, which recomputes alpha/beta/radius from the camera position and
    // would otherwise be undone by (and undo) the chase clamps. Seed its FRAME
    // from the spawn pose so the first frame is already behind the ship,
    // looking the way its nose points (BUBBLE.md §C).
    if (initial) tacticalCamera.setChaseFrame(initial.heading, initial.pitch, initial.up);
    else tacticalCamera.setChaseFrame(0, 0, { x: 0, y: 1, z: 0 });
    // Both offline and online sessions inherit the same ArenaSimulation world,
    // so this hands the chase rig the exact static BVH and arena ceiling used by
    // flight collision without building a client-only copy.
    tacticalCamera.setStaticWorld(session.sim.world.staticWorld, session.sim.world.arena.bounds);
    // The hull the rig is framing owns its own pursuit zoom (render.pursuitZoom).
    // Set before chase mode so the very first pose is already at the ship's
    // distance rather than snapping to it a frame later.
    tacticalCamera.setPursuitShip(session.shipConfigIdFor(session.playerId) ?? null);
    tacticalCamera.setChaseMode(true);

    // Other ships' sounds fade, muffle and pan with where they are, so the
    // feedback layer needs a listener and a way to place a source.
    const audioFeedback = new AudioFeedback(configService, session.playerId, audio, {
      listenerPosition,
      listenerRight,
      entityPosition: (id) => findShip(session.curSnapshot, id)?.pos ?? null,
    });
    const screenShake = new ScreenShake(configService, session.playerId, tacticalCamera, bus);
    // Takes the camera off the chase rig for the hangar spawn sequence. Built
    // per match because the pad it captures belongs to this session's arena.
    const launchCinematic = new LaunchCinematic(tacticalCamera, (id) => void audio.play(id));

    const shipOf = (id: EntityId): ShipConfig | undefined => configService.get<ShipConfig>("ship", session.shipConfigIdFor(id) ?? "");
    const killCam = new KillCam({
      camera: tacticalCamera,
      playerId: session.playerId,
      walls: session.sim.world.staticWorld,
      hullOf: (id) => viewManager.hullOf(id),
      onShot: (killerId) => {
        if (killerId === null) {
          hud.showKillCam(null);
          return;
        }
        const ship = shipOf(killerId)?.name ?? "";
        const name = session.displayNameFor(killerId) ?? ship;
        hud.showKillCam({
          name,
          ship: ship === name ? "" : ship,
          friendly: session.teamOf(killerId) === session.playerTeam,
        });
      },
    });

    const { arena: played, gamemode: rules, tuning: matchTuning, staticWorld } = session.sim.world;
    const { winCondition: goal } = rules;
    const matchFilm = new MatchFilm({
      camera: tacticalCamera,
      tuning: matchTuning,
      playerId: session.playerId,
      playerTeam: () => session.playerTeam,
      walls: staticWorld,
      sun: played.render?.skybox.sun?.dir,
      deckOf: (team) => viewManager.carriers?.deckOf(team) ?? null,
      hullOf: (id) => viewManager.hullOf(id),
      map: { name: played.name ?? "", goal: goal.type === "fragLimit" ? `${rules.name} — first to ${goal.count}` : (rules.name ?? "") },
      describe: (ship) => {
        const hull = shipOf(ship.id)?.name ?? "";
        const name = session.displayNameFor(ship.id) ?? hull;
        return { name, ship: hull === name ? "" : hull };
      },
      caption: (caption) => hud.showKillCam(caption),
      blast: { begin: (team, blastSec) => viewManager.blowUpCarrier(team, blastSec) },
      onEnding: () => {
        killCam.stop();
        launchCinematic.stop();
      },
    });

    let disposed = false;
    return {
      session,
      viewManager,
      hud,
      audioFeedback,
      screenShake,
      launchCinematic,
      killCam,
      matchFilm,
      netOverlay,
      botOverlay,
      dispose(): void {
        if (disposed) return;
        disposed = true;
        // Order is deliberate and every step is isolated (`runTeardown`): the
        // SESSION goes first so the socket is left and the ticking stops even
        // if Babylon teardown throws below, and the view roots are dropped last
        // as a belt — the Scene is shared with the next match, so a node that
        // survives here comes back as a remnant ship.
        runTeardown([
          { label: "session", run: () => { if (session instanceof NetGameSession) session.dispose(); } },
          { label: "audioFeedback", run: () => audioFeedback.dispose() },
          { label: "screenShake", run: () => screenShake.dispose() },
          { label: "launchCinematic", run: () => launchCinematic.stop() },
          { label: "killCam", run: () => killCam.stop() },
          { label: "matchFilm", run: () => matchFilm.stop() },
          { label: "netOverlay", run: () => netOverlay?.dispose() },
          { label: "botOverlay", run: () => botOverlay?.dispose() },
          { label: "hud", run: () => hud.dispose() },
          { label: "viewManager", run: () => viewManager.dispose() },
          { label: "viewRoots", run: () => viewManager.disposeRoots() },
        ]);
      },
    };
  }

  let runtime: MatchRuntime | null = null;
  let matchAssetsActive = false;
  /** A mission's ending, waiting for the kill cam to finish. */
  let afterKillCam: (() => void) | null = null;
  let simPaused = false;
  /** Blend fraction for the frame being drawn — see `renderFrame`. */
  let frameAlpha = 0;
  /** True while the sim is frozen *because the settings screen is open* (5.8). */
  let pausedBySettings = false;

  // Workbox immediately activates a fresh worker. The running page is still
  // its old bundle, so reload as soon as it is safe; `runtime` is the one
  // authoritative signal that a live match exists.
  const updateGate = createUpdateGate({ isMatchLive: () => runtime !== null });
  // The dev server never INSTALLS a worker (vite.config: `disable: command !==
  // "build"`) — but it never REMOVES one either, and a registration left at
  // scope "/" by a past `dist` build keeps serving that old shell on the same
  // origin. A hard reload bypasses the HTTP cache but NOT a controlling worker,
  // which is why "I hard-reloaded and the fix is not there" is a real symptom
  // and a genuinely confusing one. One shot per tab, so it cannot loop.
  if (import.meta.env.DEV && "serviceWorker" in navigator && navigator.serviceWorker.controller) {
    const EVICTED = "sa.devSwEvicted";
    // Every storage touch is wrapped, and the eviction itself cannot be allowed
    // to throw: this branch `return`s out of boot, so anything that escapes
    // before `reload()` leaves the page permanently blank — the exact failure
    // mode this whole file is here to stop. Blocked storage means we simply do
    // not get the one-shot guarantee, so we do not attempt the eviction at all.
    let evictedBefore: string | null = "1";
    try {
      evictedBefore = sessionStorage.getItem(EVICTED);
      if (evictedBefore === null) sessionStorage.setItem(EVICTED, "1");
    } catch {
      evictedBefore = "1"; // cannot mark it, so cannot promise one shot: skip
    }
    if (evictedBefore === null) {
      log.warn("dev build is under a service worker from a past production build — evicting and reloading", {
        scriptURL: navigator.serviceWorker.controller.scriptURL,
      });
      void (async () => {
        try {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
          if (typeof caches !== "undefined") {
            await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
          }
        } catch (error) {
          log.error("service worker eviction failed; reloading anyway", { error });
        }
        window.location.reload();
      })();
      return;
    }
  }
  if ("serviceWorker" in navigator) {
    let hadController = navigator.serviceWorker.controller !== null;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      const reloadNow = updateGate.noteControllerChange(hadController);
      hadController = true;
      if (reloadNow) location.reload();
    });
  }

  /**
   * The single place a player setting turns into behaviour (§10 5.8). Called on
   * boot, on every settings change, and once per new match runtime (a fresh
   * `ScreenShake`/`Hud` starts from its own defaults).
   *
   * The renderer choice is deliberately absent: it decides which engine gets
   * constructed at boot, so the settings screen offers a reload button instead.
   */
  function applyUserSettings(values: UserSettings = userSettings.current): void {
    quality.applyOverride(values.quality);
    audio.setMasterVolume(values.masterVolume, { persist: false });
    audio.setSfxVolume(values.sfxVolume, { persist: false });
    audio.setMusicVolume(values.musicVolume, { persist: false });
    tacticalCamera.setPanSensitivityScale(values.cameraPanSens);
    tacticalCamera.setChaseDistanceScale(values.cameraDistanceScale);
    runtime?.screenShake.setUserEnabled(values.cameraShake);
    runtime?.hud.setHapticsEnabled(values.haptics);
    runtime?.hud.setControls({
      invertPitch: values.invertPitch,
      mouseSensitivity: values.mouseSteerSens,
      touchSensitivity: values.touchSteerSens,
      aimHelp: values.aimHelp,
      fireMode: values.fireMode,
      speedControl: values.speedControl,
      keepLevel: values.keepLevel,
    });
  }

  trackInputMode();
  void learnKeyboard();
  applyUserSettings();
  userSettings.onChange((values) => applyUserSettings(values));

  /**
   * LIVE SHIP-STAT EDITS (F10 ship tool). A resolved `ShipCore` is a projection
   * computed at spawn, so without this a hull/engine/sensor or combat-role
   * edit sat invisible until the ship died — the designer saw "nothing
   * happens". The sim already shares this ConfigService offline (see
   * `World.tuning`), so re-resolving the live hulls is all that was missing.
   *
   * OFFLINE ONLY, and not a gap in the wiring: an online match is server
   * authoritative and its room pins its own ConfigService, so the local mirror
   * must keep showing what the server actually simulated. Re-resolving it here
   * would desync the prediction against a server that never saw the edit.
   */
  bus.on("config:changed", ({ id, type }) => {
    if (type !== "ship") return;
    const session = runtime?.session;
    if (!session || session instanceof NetGameSession) return;
    const touched = session.sim.refreshShipConfig(id);
    if (touched > 0) log.info(`re-resolved ${touched} live ship(s) for ${id}`);
  });

  /**
   * Freeze/unfreeze the fixed-timestep loop. Shared by the dev editor (which
   * additionally flips the camera into editor mode) and the in-match settings
   * screen (which does not — the tactical view stays exactly as the player left
   * it behind the overlay).
   */
  function setSimPaused(paused: boolean): void {
    simPaused = paused;
  }

  /**
   * Tear the current match down. Every results-screen exit goes through here so
   * the runtime is disposed exactly once and the profile is refreshed (credits /
   * xp / level may have moved server-side via `matchRewards`). Fire-and-forget:
   * the Lobby header updates through `AuthService.onChange` when it resolves.
   *
   * Idempotent and exception-safe by construction. `runtime` is cleared BEFORE
   * anything is disposed, so the loop and `renderFrame` stop touching the dying
   * match on the very next tick no matter what happens below; every remaining
   * step is isolated by `runTeardown`, because a throw partway used to leave a
   * match ticking (and audible) behind the menu.
   *
   * Music is NOT touched here: the call sites own the screen route, and the
   * "Play a New Game" path goes straight into another match — routing to
   * `menu` here would make MusicController fade the match track out, load the
   * menu track for the length of the loading screen, and fade it out again.
   */
  function endMatch(): void {
    const dying = runtime;
    runtime = null;
    matchAssetsActive = false;
    runTeardown([
      { label: "tutorial", run: () => tutorial?.attachMatch(null) },
      {
        label: "mission",
        run: () => {
          afterKillCam = null;
          mission?.dispose();
          mission = null;
        },
      },
      {
        label: "settingsPause",
        run: () => {
          if (pausedBySettings) {
            pausedBySettings = false;
            setSimPaused(false);
          }
          settingsScreen.hide();
        },
      },
      { label: "runtime", run: () => dying?.dispose() },
      // In-flight SFX voices outlive the sim that scheduled them: without this
      // the last barrage of the match plays out over the main menu (§10 5.7).
      { label: "audio", run: () => audio.stopAll() },
      // Back to the menu/hangar rigs: the chase view only exists while a ship
      // is flying (FLIGHT.md §3), and leaving it restores the orbit limits.
      {
        label: "camera",
        run: () => {
          mvpStaged = false;
          // Before the mode flips below: leaving the shot restores whichever
          // mode is live, and that has to be the one this teardown lands on.
          tacticalCamera.setCinematicShot(null);
          tacticalCamera.clearStageScreenOffset();
          tacticalCamera.setStaticWorld(null);
          tacticalCamera.setChaseMode(false);
          tacticalCamera.setHangarMode(false);
          tacticalCamera.setPursuitShip(null);
        },
      },
      // The ARENA is not part of the runtime — SceneBuilder owns it, and it
      // stayed enabled for the whole menu (owner bug 2026-08-21: "when
      // finishing a CTF game the main menu background is the CTF map, and the
      // hangar menu is also the CTF map").
      //
      // It went unnoticed on the nebula arenas because everything they stage is
      // SKY: an infinite-distance panorama the menu's own skybox draws over.
      // The rift stages solid geometry — terrain chunks, boulders, both hangar
      // bays — sitting around the origin, which is exactly where the menu parks
      // its hull and the Hangar parks its bay, so there it is unmistakable.
      //
      // Hidden rather than disposed, deliberately: `setVisible` is this class's
      // own "someone else is staging the scene" switch — it disables the whole
      // root INCLUDING the light rig, plus the unparented dust field, and the
      // editor stages over the arena the same way. Disposing instead would also
      // throw away the rebuild that `setArena` exists to avoid on a rematch.
      { label: "arena", run: () => sceneBuilder.setVisible(false) },
      { label: "profile", run: () => void authService.refreshProfile() },
    ]);
    if (updateGate.onSafeMoment()) location.reload();
  }

  /** The room is gone mid-match: there is nothing left to fly in, so say so and go home. */
  function abandonLostMatch(): void {
    log.warn("match lost — returning to lobby");
    returnToLobby(endMatch);
    lobby.showError(CONNECTION_LOST_MESSAGE);
    reprobeServerHealth();
  }

  /**
   * Open the settings overlay. In an OFFLINE match it also freezes the sim (the
   * same `simPaused` flag the dev editor uses) so a player adjusting sliders
   * doesn't get shot; online matches are server-authoritative and keep running,
   * which is why the pause is conditional rather than unconditional.
   */
  function openSettings(context: "menu" | "match"): void {
    music.setScreen(context === "match" ? "match" : "menu");
    const pauseable = context === "match" && runtime !== null && !(runtime.session instanceof NetGameSession);
    if (pauseable) {
      pausedBySettings = true;
      setSimPaused(true);
    }
    settingsScreen.show({
      context,
      onClose: () => {
        if (pausedBySettings) {
          pausedBySettings = false;
          setSimPaused(false);
        }
      },
      // TEMPORARY(designer-access): remove with the settings-screen designer
      // button. The editor pauses the sim itself, so unwind the settings pause
      // first rather than leaving two owners of the same flag.
      onOpenDesigner: () => {
        if (pausedBySettings) {
          pausedBySettings = false;
          setSimPaused(false);
        }
        void openDesigner();
      },
      // Mid-match only: abandon the match outright and land in the lobby.
      // endMatch() already unwinds the settings pause and the chase rig.
      onQuitToMenu:
        context === "match"
          ? () => {
              log.info("quit to main menu from settings");
              returnToLobby(() => {
                // Walking out of the match walks out of the lesson: a director
                // still waiting on a throttle nobody can push is a dead end.
                tutorial?.skip();
                endMatch();
              });
            }
          : undefined,
    });
  }

  /** The last match the player started — what "Play again" repeats (5.8). */
  let lastChoice: LobbyChoice | null = null;

  // Theme hot-reload fans out to the 5.7 juice/audio consumers (the HUD wires
  // its own colors/layout/haptics; camera shake listens for `camera.*` itself).
  bus.on("config:changed", (evt) => {
    if (evt.type !== "theme") return;
    const settings = audioSettingsOf(configService.get<ThemeConfig>("theme", "theme.default"));
    audio.applySettings(settings);
    music.applySettings(settings.music);
    runtime?.viewManager.refreshJuice();
    runtime?.audioFeedback.refresh();
  });

  /**
   * The menu's 3D backdrop — the pilot's main hull on lunar regolith with Earth
   * behind it. Built lazily on first show (the pack may not author one) and torn
   * down when the menu closes, because it owns the scene's camera, environment
   * texture and clear colour and must not hold them while a match runs.
   */
  let menuDiorama: MenuDiorama | null = null;
  /** Whether the main menu is the screen on show (the editor asks before restoring). */
  function isMenuVisible(): boolean {
    return lobby.visible;
  }
  /** Stage or tear down the backdrop; returns the live diorama, or null when the pack authors none. */
  function setMenuDiorama(visible: boolean): MenuDiorama | null {
    if (!visible) {
      menuDiorama?.dispose();
      menuDiorama = null;
      return null;
    }
    const authored = configService.get<ThemeConfig>("theme", "theme.default")?.menu?.scene;
    if (!authored || (authored.kind ?? "none") === "none") return null;
    if (!menuDiorama) menuDiorama = new MenuDiorama(scene, configService, preloadAssets, authored);
    const selection = loadHangarSelection();
    const shipId = selection.shipId ?? playerShips(configService)[0]?.id ?? null;
    menuDiorama.showHull(shipId, shipId ? ownership.selectedCosmetic(shipId) : null);
    menuDiorama.activate();
    return menuDiorama;
  }

  /**
   * How long the return curtain stays up at minimum. A cached backdrop is ready
   * almost at once, and a curtain that appears for three frames reads as a
   * glitch rather than as a transition.
   */
  const CURTAIN_MIN_MS = 500;

  /**
   * Land in the lobby with its backdrop already REAL (owner 2026-08-21).
   *
   * Leaving a match disposes the menu diorama, so showing the lobby
   * immediately meant watching the Milky Way, the star and the hull pop in one
   * by one over an empty scene. This runs the same sequence the launch does —
   * cover, build, wait for `ready()`, uncover — using the launch screen itself
   * as the cover, so the rebuild happens behind the screen the player already
   * reads as "getting ready".
   *
   * `teardown` runs UNDER the curtain: ending the match is part of what must
   * not be seen. Without the launch markup (the editor entry, unit tests) this
   * degrades to exactly the old behaviour rather than hiding the menu behind a
   * cover that does not exist.
   */
  function returnToLobby(teardown: () => void): void {
    // Nothing to rebuild when the backdrop is still standing (the lobby was
    // already the screen underneath), and a curtain over that is a beat of
    // waiting bought for nothing.
    const curtain = menuDiorama === null ? boot : null;
    curtain?.cover();
    const coveredAt = performance.now();
    teardown();
    music.setScreen("menu");
    lobby.show();
    if (!curtain) return;
    void (async () => {
      // The same wait the launch performs, and it is the whole point: `ready()`
      // resolves once the backdrop's assets have settled AND a frame has been
      // drawn with them — or on its own timeout, so a slow load delays the
      // menu but can never withhold it.
      await menuDiorama?.ready();
      await curtain.dismiss(Math.max(0, CURTAIN_MIN_MS - (performance.now() - coveredAt)));
    })();
  }

  const lobby = new Lobby(
    document.body,
    configService,
    authService,
    serverHealth,
    {
      onChoose: (choice: LobbyChoice) => {
        void launchChoice(choice);
      },
      onLogout: () => {
        // Log out: drop the session and fall back to the auth gate.
        authService.logout();
        lobby.hide();
        music.setScreen("menu");
        authScreen.show();
      },
      onAccountRequested: (tab) => {
        lobby.hide();
        music.setScreen("menu");
        authScreen.show();
        if (tab === "register") authScreen.showRegisterTab();
        else authScreen.showLoginTab();
      },
      onHangarRequested: () => void openHangar(),
      onShopRequested: () => openShop(),
      // The settings overlay stacks ON TOP of the lobby (z-index 40 vs 20), so
      // there is nothing to restore when it closes.
      onSettingsRequested: () => openSettings("menu"),
      onVisibilityChange: (visible) => setMenuDiorama(visible),
    },
    bus,
  );
  lobby.hide();


  const matchLoading = new MatchLoadingScreen(document.body, configService, bus);

  const settingsScreen = new SettingsScreen(document.body, {
    configs: configService,
    audio,
    settings: userSettings,
  });

  // One ownership ledger for the whole session: the Shop buys through it and
  // the Hangar gates on it, so the two can never disagree about what is owned.
  const ownership = createSessionOwnership(authService, configService);
  const ensureOwnershipReady = () => ownership.refresh().catch((err: unknown) => log.warn("ownership read failed", err));
  void ensureOwnershipReady();
  const hangarModelQueue = new ModelLoadQueue(preloadAssets, {
    gapMs: 250,
    isPaused: () => matchAssetsActive || runtime !== null,
  });

  /** The hangar is a download of its own, fetched once the menu has settled or on the first click. */
  let hangar: Hangar | null = null;
  let hangarDownload: Promise<void> | null = null;
  /** False again when the player went somewhere else while it was still on its way. */
  let hangarWanted = false;

  function fetchHangar(): Promise<void> {
    hangarDownload ??= import("./game/screens/Hangar.js").then(
      (screen) => {
        hangar = new screen.Hangar(document.body, {
          scene,
          configs: configService,
          auth: authService,
          camera: tacticalCamera,
          ownership,
          ownershipReady: ensureOwnershipReady,
          assets: preloadAssets,
          models: hangarModelQueue,
          particles: quality.current.particles,
          onClose: () => returnToLobby(closeHangar),
          onShop: (moduleName) => {
            closeHangar();
            openShop("modules", moduleName);
          },
          onLoadoutChanged: () => tutorial?.noteLoadoutChanged(),
        });
      },
      (err: unknown) => {
        hangarDownload = null; // the next click asks again
        throw err;
      },
    );
    return hangarDownload;
  }

  /** The screen it opens from stays up until there is a hangar to put in its place. */
  async function openHangar(): Promise<void> {
    hangarWanted = true;
    try {
      await fetchHangar();
    } catch (err) {
      log.error("the hangar could not be loaded", err);
      if (!lobby.visible) returnToLobby(() => shop.hide());
      lobby.showError("The hangar could not be loaded. Check your connection, then reload the page.");
      return;
    }
    if (!hangarWanted || !hangar) return;
    lobby.hide();
    shop.hide();
    music.setScreen("hangar");
    // Showing it again would rebuild it under the player's hands.
    if (!hangar.isOpen) hangar.show();
    tutorial?.noteScreen("hangar");
  }

  function closeHangar(): void {
    hangarWanted = false;
    if (hangar?.isOpen) hangar.hide();
  }

  /** A shop opened from the hangar, on the tab it was opened for, goes back to the hangar. */
  let shopCameFromHangar = false;
  function openShop(tab?: ShopTab, filter?: string): void {
    shopCameFromHangar = tab !== undefined;
    lobby.hide();
    music.setScreen("shop");
    for (const job of allHangarShipJobs(configService)) void hangarModelQueue.enqueue(job);
    if (!shop.isOpen) shop.show();
    if (tab) shop.selectTab(tab, filter);
    tutorial?.noteScreen("shop");
  }

  const shop = new ShopScreen(
    document.body,
    configService,
    ownership,
    {
      onClose: () => {
        if (shopCameFromHangar) void openHangar();
        else returnToLobby(() => shop.hide());
      },
      // The two numbers `/api/modules/buy` judges a purchase against. Without
      // them the shop could only learn a refusal by making it: a level-locked
      // module offered a fully enabled Buy and answered with a 403. Anonymous
      // (offline ledger) is deliberately null, not level 0 — nothing is being
      // enforced there, and its wallet is permanently 0.
      pilot: () => {
        const state = authService.getState();
        return state.status === "authed" ? { level: state.profile.level } : null;
      },
    },
    bus,
  );

  // --- Tutorial (owner 2026-08-08) ------------------------------------------
  //
  // Flight school is a CONTENT config walked by a {@link TutorialDirector}. This
  // file owns only the four things a director cannot do for itself: move the
  // player between screens, stand up (and tear down) its offline match, draw the
  // coach mark, and remember the run happened. WHICH lessons exist, in what
  // order, and what counts as done all live in `content/tutorials/*.json`.
  let tutorial: TutorialDirector | null = null;
  let tutorialOverlay: TutorialOverlay | null = null;
  /** The staging of a tutorial that is a mission. Lives as long as its match, so past the director's end. */
  let mission: MissionStage | null = null;
  /** Ledger size at the last change, so only GROWTH counts as a purchase. */
  let ownedCount = ownedItemCount();
  function ownedItemCount(): number {
    return ownership.ownedShips().size + ownership.ownedModules().size + ownership.ownedCosmetics().size;
  }
  ownership.onChange(() => {
    const owned = ownedItemCount();
    if (owned > ownedCount) tutorial?.notePurchase();
    ownedCount = owned;
  });

  const tutorialHost: TutorialHost = {
    navigate(stage) {
      switch (stage) {
        case "flight":
          if (!runtime) void startTutorialMatch();
          break;
        case "lobby":
          returnToLobby(() => {
            leaveTutorialMatch();
            closeHangar();
            shop.hide();
          });
          tutorial?.noteScreen("lobby");
          break;
        case "hangar":
          leaveTutorialMatch();
          void openHangar();
          break;
        case "shop":
          leaveTutorialMatch();
          closeHangar();
          openShop();
          break;
      }
    },
    present(view) {
      if (view?.cinematic) runtime?.hud.ceaseFire();
      tutorialOverlay?.present(view?.cinematic ? null : view);
      mission?.present(view);
    },
    stage(step, cut) {
      mission?.enter(step, cut);
    },
    finish(outcome, config) {
      log.info("tutorial finished", { outcome });
      // A SKIP counts as completion: the player made a decision, and asking
      // again would be the game arguing with them.
      if (!isMission(config)) markTutorialCompleted();
      else if (outcome === "completed") markMissionCompleted(config.id);
      const score = { kills: tutorial?.kills ?? 0, seconds: tutorial?.flightSec ?? 0 };
      const { downed = false, loss = null } = tutorial ?? {};
      tutorial = null;
      tutorialOverlay?.dispose();
      tutorialOverlay = null;
      if (mission && outcome !== "skipped") {
        // See who did it before being told how it went.
        if (downed && runtime?.killCam.playing) {
          const from = runtime.killCam.wreckEye;
          afterKillCam = () => mission?.conclude(outcome, score, from, loss);
        } else mission.conclude(outcome, score, downed ? tacticalCamera.camera.globalPosition : null, loss);
        return;
      }
      if (outcome === "completed") {
        showTutorialToast(config.completeToast);
        return;
      }
      // Skipped: put them back somewhere they can play from.
      returnToLobby(() => {
        if (runtime) endMatch();
        closeHangar();
        shop.hide();
      });
    },
  };

  /** End the tutorial's match, if one is running, and unbind it from the director. */
  function leaveTutorialMatch(): void {
    if (runtime) endMatch();
    tutorial?.attachMatch(null);
  }

  /** Launch flight school from the menu button, or the mission named by `id`. */
  function startTutorial(id = BASICS_TUTORIAL_ID, again = false): void {
    const config =
      configService.get<TutorialConfig>("tutorial", id) ??
      configService.getAll<TutorialConfig>("tutorial")[0];
    if (!config) {
      lobby.showError("This content pack ships no tutorial.");
      return;
    }
    tutorial?.dispose();
    tutorialOverlay?.dispose();
    tutorialOverlay = new TutorialOverlay(document.body, {
      onSkip: () => tutorial?.skip(),
      onConfirm: () => tutorial?.acknowledge(),
      mission: isMission(config),
    });
    tutorial = new TutorialDirector(config, configService, tutorialHost);
    // Trying again should not mean hearing the whole story again.
    tutorial.begin(again);
  }

  /**
   * The tutorial's own offline match. Deliberately NOT `startMatch`: its gamemode
   * carries no rewards, no clock and no roster — every ship in it is spawned by a
   * step. A mission is flown in the Hangar's ship, like any other match. Flight
   * school keeps its authored one: the lessons name a specific cooldown ring and
   * a specific energy ring.
   */
  async function startTutorialMatch(): Promise<void> {
    const config = tutorial?.config;
    if (!config) return;
    lobby.hide();
    closeHangar();
    shop.hide();
    const orbits = tutorial?.currentStep?.orbit ? config.steps.flatMap((step) => (step.orbit ? [step.orbit.side] : [])) : [];
    if (orbits.length === 0) music.setScreen("match");
    matchLoading.showPending(config.loading ?? "Building flight school");
    try {
      const stageModule = isMission(config) ? import("./game/solo/MissionStage.js") : null;
      const scoreLoading = orbits.length > 0 ? music.preload(config.score) : null;
      const globeLoading = orbits.length > 0
        ? import("./game/solo/OrbitView.js").then(({ OrbitView }) =>
            OrbitView.load(scene, [...new Set(orbits)], qualityTierRank(quality.currentTier) >= qualityTierRank("high")))
        : null;
      const authState = authService.getState();
      const own = isMission(config) ? loadHangarSelection() : null;
      const ship = resolvePlayerShipId(configService, own?.shipId ?? config.pilot.ship);
      // A ship that was never fitted out flies what the mission gives its own.
      const fitting = own?.moduleIds ?? (ship === config.pilot.ship ? config.pilot.fitting : null);
      const session = new GameSession(
        configService,
        config.arena ?? gamemodeArena(config.gamemode) ?? FALLBACK_ARENA_ID,
        config.gamemode,
        1,
        {
          playerShipId: ship,
          playerFitting: fitting,
          playerCosmeticId: own ? ownership.selectedCosmetic(ship) : null,
          playerSpawnPoint: config.pilot.spawnPoint,
          playerDisplayName: authState.status === "authed" ? authState.profile.displayName : "Cadet",
        },
      );
      // Nobody joins a scripted match, so the ships its steps name are all there will ever be.
      const cast = config.steps.flatMap((step) => [step.spawn?.ship, ...(step.wave ?? []).map((ship) => ship.ship), step.arrivals?.ship]);
      AssetRegistry.forgetFailedModels(scene);
      await prepareSessionArena(session, undefined, new Set([ship, ...cast.filter((id) => id !== undefined)]));
      const { MissionStage } = (await stageModule) ?? {};
      const globe = await globeLoading;
      // Worth a moment's wait, not a long one: the film works without its music.
      await Promise.race([scoreLoading, new Promise((resolve) => setTimeout(resolve, 4000))]);
      await matchLoading.dismiss();
      if (tutorial?.config !== config) {
        globe?.dispose();
        return; // left while it was loading
      }
      if (!globe) tutorial.dropOpening();
      activateSession(session, { kind: "tutorial", id: config.id });
      if (MissionStage) {
        const campaign = campaignOf(configService.getAll<TutorialConfig>("tutorial"));
        const next = campaign[campaign.findIndex(({ id }) => id === config.id) + 1];
        mission = new MissionStage({ ...config, pilot: { ...config.pilot, ship } }, {
          scene,
          configs: configService,
          camera: tacticalCamera,
          audio,
          arena: session.sim.world.arena,
          particles: quality.current.particles,
          view: runtime!.viewManager,
          globe,
          project: flightBinding.project,
          onOpening: (playing) => music.setScreen(playing ? config.score : "match"),
          screen: {
            onSkip: () => tutorial?.skipShot(),
            onAgain: () => {
              endMatch();
              startTutorial(config.id, true);
            },
            onMenu: () => returnToLobby(endMatch),
            onNext: next && (() => {
              endMatch();
              startTutorial(next.id);
            }),
          },
        });
      }
      tutorial.attachMatch(session);
    } catch (err) {
      abandonLaunch();
      log.error("failed to start the tutorial match", err);
      // Skipping lands in the lobby, and showing the lobby clears its status line.
      tutorial?.skip();
      lobby.showError(err instanceof Error ? err.message : "Could not start the tutorial");
    }
  }

  const authScreen = new AuthScreen(
    document.body,
    authService,
    () => {
      authScreen.hide();
      if (new URLSearchParams(window.location.search).has("editor")) void openDesigner();
      else {
        music.setScreen("menu");
        lobby.show();
      }
    },
    () => {
      // Skip goes to the Lobby anonymously; online modes remain disabled, while
      // the offline Tutorial is still available.
      authScreen.hide();
      music.setScreen("menu");
      lobby.show();
    },
    configService,
  );
  authScreen.hide();

  boot?.settle("interface", "ok", "theme · fonts · menu");

  // Start the menu's 3D backdrop NOW, behind the boot screen (owner
  // 2026-08-21). Building the diorama only KICKS its fetches — the Milky Way
  // cubemap and the hull GLB are hundreds of KB each — so leaving it until the
  // lobby is shown meant the boot screen faded onto a black scene and the menu
  // arrived a beat later. The player is already waiting through the launch
  // sequence; this spends that wait instead of adding a second one after it.
  //
  // It is built whichever screen ends up on top, because the auth gate is a
  // full-viewport overlay: worst case the work is done and unseen, which is
  // exactly what a preload is.
  // Held rather than re-read: showing the lobby calls this again and gets the
  // same instance back, so the handle stays the one to wait on.
  const warmingDiorama = setMenuDiorama(true);

  // --- Auth join: everything above was built while the restore was in flight ---
  //
  // The three gates below are the only places the boot path reads the session
  // SYNCHRONOUSLY, and each would silently take the anonymous branch if it ran
  // first — so this is where the wait has to land, and it has to land before
  // them. (Everything constructed above only holds the service and re-reads it
  // through `onChange`: the ownership ledger and the Hangar repaint
  // themselves when the session arrives.)
  await authRestored;

  // A dev-admin session STORED while the page was on localhost must not survive
  // a visit via the LAN hostname: restore() would silently resurrect it and the
  // phone + laptop would again collapse into one identity (see the dev-login
  // localhost gate below — this closes the restored-session path it misses).
  const onLocalhost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  if (import.meta.env.DEV && !onLocalhost && authService.getState().status === "authed" && authService.isDevSession()) {
    log.info("dropping restored dev-admin session on a LAN hostname — use guest/login instead");
    authService.logout();
  }

  // DEV convenience: skip the login screen with an instant admin session
  // (server-side dev-login route; hard-absent in production). Escape hatches
  // for testing the real auth flow: `?login=1` for one boot, or
  // `localStorage["sa.devLogin"] = "off"` until cleared.
  // Localhost ONLY: a phone joining over the LAN (http://<pc-ip>:5173) must get
  // the auth screen and its own guest identity — if every dev client silently
  // became the same admin account, two devices could never matchmake against
  // each other (the queue de-duplicates per player).
  if (
    import.meta.env.DEV &&
    ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
    authService.getState().status !== "authed" &&
    !new URLSearchParams(window.location.search).has("login") &&
    localStorage.getItem("sa.devLogin") !== "off"
  ) {
    const ok = await authService.devLogin();
    if (ok) log.info("dev-login: authenticated as admin (use ?login=1 to test the auth screen)");
  }

  if (new URLSearchParams(window.location.search).has("editor") && authService.getState().status === "authed") void openDesigner();

  // --- Boot stage 3: is the game server actually there? ---
  //
  // The answer changes what the menu is allowed to offer, so it is resolved
  // BEFORE the first screen paints rather than discovered by a player tapping a
  // button and getting a raw fetch error.
  boot?.begin("server");
  const health = await healthProbe;
  if (health.online) {
    const identity = [
      health.protocolVersion === undefined ? null : `protocol ${health.protocolVersion}`,
      health.tickRate === undefined ? null : `${health.tickRate} Hz`,
    ]
      .filter((part): part is string => part !== null)
      .join(" · ");
    boot?.settle("server", "ok", identity);
  } else {
    log.warn(`game server unreachable: ${health.detail}`);
    boot?.settle("server", "warn", health.detail);
    boot?.note(`${SERVER_OFFLINE_MESSAGE} — every mode is available locally.`, "warn");
  }

  if (authService.getState().status === "authed" || !health.online) {
    // No reachable server means the auth gate has exactly one working control
    // (the "Skip" link) — a static host (GitHub Pages) or a dead server should
    // land the player straight in the Lobby, where every mode works anonymously
    // against local bots, the SERVER OFFLINE badge explains the fallback, and the
    // "Log in / Sign up" link reopens the gate if the server comes back.
    music.setScreen("menu");
    lobby.show();
  } else {
    music.setScreen("menu");
    authScreen.show();
  }
  // Say what the last beat is spent on. Without this the subtitle reads READY
  // while the screen visibly does not go away, which is worse than a slightly
  // longer launch: the player is told it is done and then made to wait.
  boot?.subtitle("STAGING");

  // All three AWAITED, and in this order. The fullscreen offer was made over the
  // publisher card at the top of the launch (see `fullscreenOffer`), so the
  // player has had the whole sequence to answer it; waiting on it here is what
  // stops the menu being revealed underneath a dialog they never dismissed.
  // Then the backdrop, warmed since the interface stage: `ready()` returns as
  // soon as its assets have settled AND one frame has been drawn with them, or
  // after its own timeout — a slow CDN delays the menu, it never withholds it.
  await fullscreenOffer?.closed;
  await warmingDiorama?.ready();
  // Hold the boot screen a beat longer when it has bad news, so the player reads
  // it once here before meeting the same message as a lobby badge.
  boot?.subtitle(health.online ? "READY" : "READY — OFFLINE");
  await boot?.dismiss(health.online ? 0 : 1600);
  // The menu is up and idle: have the hangar ready before it is asked for. A
  // failure says nothing here; the click that needs it tries again and tells.
  void fetchHangar().catch(() => undefined);

  /**
   * The Hangar's chosen hull (ROADMAP §9 4.5), as additive NetGameSession join
   * options. No fitting id: since 2026-08-22 a pilot has ONE loadout per hull
   * and the server derives that row's id from the authenticated user plus the
   * hull named here, so there is nothing for the client to hold or send.
   */
  function hangarJoinOptions(): { shipId?: string; cosmeticId?: string } {
    const sel = loadHangarSelection();
    const opts: { shipId?: string; cosmeticId?: string } = {};
    if (sel.shipId) opts.shipId = sel.shipId;
    // Stated, not assumed: the room re-reads its own selection when this is
    // absent, and re-validates ownership either way.
    const cosmeticId = sel.shipId ? ownership.selectedCosmetic(sel.shipId) : null;
    if (cosmeticId) opts.cosmeticId = cosmeticId;
    return opts;
  }

  async function launchChoice(choice: LobbyChoice): Promise<void> {
    if (choice.kind === "tutorial") {
      startTutorial(choice.id);
      return;
    }
    // Ask again before going local: the verdict on screen can be stale (a server
    // that came back, one missed probe), and a bot match nobody asked for is a
    // worse outcome than a short wait behind the lobby's "Connecting…".
    if (!serverHealth.current.online && !(await serverHealth.refresh()).online) {
      await startBotMatch(choice);
      return;
    }
    await startOnlineMatch(choice);
  }

  /**
   * Re-check reachability after a join failed with a network error. Fire-and-
   * forget: it exists so a server that comes back up (a restarted dev process,
   * a reconnected phone) clears the badge on its own instead of forcing a page
   * reload. A still-dead server just confirms the state already shown.
   */
  function reprobeServerHealth(): void {
    void serverHealth.refresh();
  }

  /**
   * The mode's PINNED arena: for the tutorial, whose scripted steps assume one
   * map, and for a room that does not say which it is on.
   */
  function gamemodeArena(gamemodeId: string): string | undefined {
    return configService.get<GamemodeConfig>("gamemode", gamemodeId)?.defaultArena;
  }

  /**
   * MAP ROTATION for a match this client SIMULATES (owner request 2026-08-21).
   * Online the room picks; see `arenaChoicesOf` in shared for the whole rule.
   */
  function rotatedArena(gamemodeId: string): string | undefined {
    const choices = arenaChoicesOf(configService.get<GamemodeConfig>("gamemode", gamemodeId));
    return pickArena(choices, Math.random());
  }

  /**
   * How long the launch screen looks for pilots before starting anyway. Only a
   * pack whose gamemode declares no usable bots can reach it: the room's own
   * backfill lands far sooner. Past it, the match starts and the in-match lobby
   * overlay keeps reporting the wait, which is the pre-2026-08 behaviour.
   */
  const MATCH_SEARCH_TIMEOUT_MS = 60_000;

  /** The arena's skybox as a ready-to-use CSS `url()`, for the launch card art. */
  function arenaArt(arenaId: string): string | null {
    const texture = configService.get<ArenaConfig>("arena", arenaId)?.render?.skybox.texture;
    return texture ? `url("${import.meta.env.BASE_URL}content/${texture}")` : null;
  }

  /** Pilots per team the chosen mode seats — the launch card's empty slots. */
  function gamemodeTeamSize(gamemodeId: string): number {
    const gamemode = configService.get<GamemodeConfig>("gamemode", gamemodeId);
    return gamemode ? teamSizeOf(gamemode) : 1;
  }

  /**
   * ONLINE launch (ROADMAP §7 2.8, reordered 2026-08-14).
   *
   * The first thing a player sees is the search: a count-UP clock and both team
   * rosters, growing as real pilots join and again when the room backfills the
   * rest with bots. The arena scene and every match model load CONCURRENTLY with
   * that wait, so "players found" is usually the last thing missing; if it is
   * not, the same card shows what preload is left instead of blocking on it.
   */
  async function startOnlineMatch(choice: Extract<LobbyChoice, { kind: "online" }>): Promise<void> {
    lobby.hide();
    closeHangar();
    music.setScreen("match");
    let cancelled = false;
    let noteCancelled: () => void = () => {};
    const cancelSignal = new Promise<void>((resolve) => {
      noteCancelled = resolve;
    });
    matchLoading.showSearching({
      teamSize: gamemodeTeamSize(choice.gamemode),
      title: configService.get<GamemodeConfig>("gamemode", choice.gamemode)?.name ?? "",
      onCancel: () => {
        cancelled = true;
        noteCancelled();
        returnToLobby(abandonLaunch);
      },
    });
    let session: NetGameSession | null = null;
    try {
      const joinOptions = {
        gamemode: choice.gamemode,
        ...hangarJoinOptions(),
        token: authService.getAccessToken() ?? undefined,
      };
      // The room picks the map, so a seat in one comes before anything is built.
      const seat = await NetClient.reserve(joinOptions);
      if (cancelled) return;
      const arenaId = configService.get("arena", seat.arenaId ?? "") ? seat.arenaId! : (gamemodeArena(choice.gamemode) ?? FALLBACK_ARENA_ID);
      matchLoading.showMap(configService.get<ArenaConfig>("arena", arenaId)?.name ?? arenaId, arenaArt(arenaId));
      // Kicked off BEFORE going in: the map is what makes a match start slow, and
      // the queue wait is free time to spend on it.
      const assets = beginMatchAssets(arenaId, choice.gamemode);
      void assets.preload.all.catch(() => {
        /* Surfaced by the awaited copy below; this only marks it handled. */
      });
      session = await NetGameSession.join(configService, { ...joinOptions, arena: arenaId }, seat.reservation);
      if (cancelled) {
        session.dispose();
        return;
      }
      const joined = session;
      const outcome = await waitForMatchStart(joined, {
        onRoster: (snapshot) => matchLoading.setRoster(loadingRoster(joined, snapshot)),
        timeoutMs: MATCH_SEARCH_TIMEOUT_MS,
        cancelled: cancelSignal,
        lost: joined.lost,
      });
      if (cancelled || outcome === "cancelled") {
        session.dispose();
        return;
      }
      if (outcome === "lost") throw new Error(CONNECTION_LOST_MESSAGE);
      if (outcome === "timeout") log.warn("room never left its lobby — starting anyway");
      await prepareSessionArena(session, assets);
      if (cancelled) {
        session.dispose();
        return;
      }
      await matchLoading.dismiss();
      if (cancelled) {
        session.dispose();
        return;
      }
      if (session.connection === "closed") throw new Error(CONNECTION_LOST_MESSAGE);
      activateSession(session, choice);
    } catch (err) {
      // Drop the socket unless the match actually took ownership of it — a
      // half-joined room would otherwise keep this client in its roster.
      if (session && runtime?.session !== session) session.dispose();
      if (cancelled) return;
      log.error("failed to start match", err);
      // "Nothing answered" is a different fact from "the server said no", and
      // only the second one has a message worth showing. The first used to reach
      // the player as a raw `NetworkError when attempting to fetch resource.`;
      // it now raises the same SERVER OFFLINE badge the boot probe does, and a
      // background re-probe clears it if the server comes back.
      if (looksLikeServerUnreachable(err)) {
        abandonLaunch();
        lobby.showServerOffline("join attempt got no answer");
        reprobeServerHealth();
        await startBotMatch(choice);
      } else {
        returnToLobby(abandonLaunch);
        lobby.showError(err instanceof Error ? err.message : "Connection failed");
      }
    }
  }

  /**
   * Static-host/dead-server fallback: identical mode and arena, bot-filled teams.
   * Shares the online launch card — the roster simply arrives complete, because
   * the local session seats every bot at construction.
   */
  async function startBotMatch(choice: Extract<LobbyChoice, { kind: "online" }>): Promise<void> {
    lobby.hide();
    closeHangar();
    music.setScreen("match");
    // This client owns the sim, so the mode's map rotation applies here.
    const arenaId = rotatedArena(choice.gamemode) ?? FALLBACK_ARENA_ID;
    matchLoading.showSearching({
      teamSize: gamemodeTeamSize(choice.gamemode),
      title: configService.get<ArenaConfig>("arena", arenaId)?.name ?? arenaId,
      art: arenaArt(arenaId),
    });
    const assets = beginMatchAssets(arenaId, choice.gamemode);
    void assets.preload.all.catch(() => {
      /* Surfaced by the awaited copy below; this only marks it handled. */
    });
    try {
      const selection = loadHangarSelection();
      const authState = authService.getState();
      const session = new GameSession(
        configService,
        arenaId,
        choice.gamemode,
        Date.now() >>> 0,
        {
          fillBotTeams: true,
          playerDisplayName: authState.status === "authed" ? authState.profile.displayName : "Pilot",
          playerShipId: selection.shipId,
          playerFitting: selection.moduleIds,
          playerCosmeticId: selection.shipId ? ownership.selectedCosmetic(selection.shipId) : null,
        },
      );
      // Every bot is already seated locally, so the search card shows the full
      // roster for whatever is left of the preload rather than an empty grid.
      matchLoading.setRoster(loadingRoster(session));
      await prepareSessionArena(session, assets);
      await matchLoading.dismiss();
      activateSession(session, choice);
    } catch (err) {
      log.error("failed to start local bot match", err);
      returnToLobby(abandonLaunch);
      lobby.showError(err instanceof Error ? err.message : "Local match failed");
    }
  }

  /**
   * Undo a launch that never became a match: drop the launch screen and take the
   * arena back down. `beginMatchAssets` stages that arena before anyone has
   * joined, and only {@link endMatch} used to remove it — so backing out of a
   * search left the match map standing behind the main menu.
   */
  function abandonLaunch(): void {
    matchAssetsActive = false;
    matchLoading.hide();
    sceneBuilder.setVisible(false);
  }

  /** An arena build + model preload already running behind the launch screen. */
  interface PendingMatchAssets {
    arenaId: string;
    preload: MatchPreload;
  }

  /**
   * Start building the arena and loading its models NOW, reporting progress to
   * the launch screen. Callers keep the handle and await it only when the match
   * is otherwise ready to go — which is what lets the search run concurrently.
   */
  function beginMatchAssets(arenaId: string, gamemodeId: string): PendingMatchAssets {
    matchAssetsActive = true;
    AssetRegistry.forgetFailedModels(scene);
    setArena(arenaId, gamemodeId);
    return {
      arenaId,
      preload: preloadMatchModels(
        preloadAssets,
        configService,
        arenaId,
        (loaded, total) => matchLoading.setAssetProgress(loaded, total),
        quality.current.scene.ships?.lodBias,
        undefined,
        gamemodeId,
      ),
    };
  }

  /**
   * The ship configs this roster actually seats. The snapshot carries no config
   * id, so the session's own entity → ship map is the only way to name them.
   */
  function seatedHulls(session: GameSession): Set<string> {
    const seated = new Set<string>();
    for (const ship of session.rosterSnapshot.ships) {
      const configId = session.shipConfigIdFor(ship.id);
      if (configId) seated.add(configId);
    }
    return seated;
  }

  /**
   * Resolve and fully preload an arena before any synchronous entity view can
   * choose (and retain) a procedural fallback master for its asteroid. Adopts an
   * in-flight preload when it covers the arena the session actually resolved
   * (the normal case — the room said which it is on).
   *
   * A matchmade launch — the only path that hands over a `pending` handle — has
   * its FINAL roster by now, so it blocks on the hulls that roster seats and lets
   * the rest finish behind the match: a duel waits on one hull instead of the
   * whole fleet. Every other caller (the tutorial, an editor playtest) spawns
   * ships from a script long after launch, and for those the only safe blocking
   * set is all of them.
   */
  async function prepareSessionArena(
    session: GameSession,
    pending?: PendingMatchAssets,
    shipIds?: ReadonlySet<string>,
  ): Promise<void> {
    matchAssetsActive = true;
    setArena(session.arenaId, session.sim.world.gamemode.id);
    matchLoading.showSession(session, import.meta.env.BASE_URL);
    if (pending && pending.arenaId === session.arenaId) {
      await pending.preload.ready(seatedHulls(session));
      return;
    }
    await preloadMatchModels(
      preloadAssets,
      configService,
      session.arenaId,
      (loaded, total) => matchLoading.setAssetProgress(loaded, total),
      quality.current.scene.ships?.lodBias,
      shipIds,
      session.sim.world.gamemode.id,
    ).ready();
  }

  /** Activate a session whose arena assets have already been prepared. */
  function activateSession(session: GameSession, choice: LobbyChoice): void {
    // Never let one match overwrite another. Most callers already ran
    // `endMatch()`, but the dev editor's playtest launch does not — and an
    // overwritten runtime is unreachable, so its session would keep ticking,
    // its room stay joined and its ship nodes stay in the shared Scene forever.
    if (runtime) endMatch();
    matchAssetsActive = false;
    music.setScreen("match");
    runtime = createMatchRuntime(session);
    lastChoice = choice;
    applyUserSettings();
    quality.beginMatch();
    telemetry.beginMatch();
    lobby.hide();
    closeHangar();
  }

  // --- Fixed-timestep sim loop (SIM_TICK_RATE), driven by render delta ---
  const tuning = configService.getAll<TuningConfig>("tuning")[0];
  const loop = new GameLoop((fixedDt) => runtime?.session.tick(fixedDt), {
    maxTicksPerStep: tuning?.maxTicksPerFrame ?? 5,
  });
  // Editor tuning edits reconfigure the running loop's tick clamp live —
  // constructed-once caches are exactly what the tool-propagation audit hunts.
  bus.on("config:changed", (evt) => {
    if (evt.type !== "tuning") return;
    const fresh = configService.getAll<TuningConfig>("tuning")[0];
    loop.setMaxTicksPerStep(fresh?.maxTicksPerFrame ?? 5);
  });

  function renderFrame(dtMsOverride?: number): void {
    const dtMs = dtMsOverride ?? engine.getDeltaTime();
    if (!simPaused && mission?.pace !== 0) loop.step(dtMs * (mission?.pace ?? 1));

    if (runtime) {
      // Resample the session for THIS frame before anything reads its snapshots.
      // Offline that is a no-op returning the loop accumulator's phase; online
      // the session re-reads its snapshot buffer at the current instant and
      // needs no further blend (GameSession.sampleForRender). Skipped while
      // paused, which freezes the drawn frame exactly as it freezes the loop.
      if (!simPaused) frameAlpha = runtime.session.sampleForRender(loop.alpha);
      const prev = runtime.session.prevSnapshot;
      const cur = runtime.session.curSnapshot;
      const alpha = frameAlpha;

      // Drive the camera follow node from the interpolated player position.
      const pp = findShip(prev, runtime.session.playerId);
      const pc = findShip(cur, runtime.session.playerId);
      if (pc) {
        const bx = pp ? pp.pos.x : pc.pos.x;
        // The follow point tracks the ship's ALTITUDE too (BUBBLE.md §C) — it
        // used to be pinned to the old ground-plane offset, which would have left
        // the camera at sea level while the player climbed the bubble.
        const by = pp ? pp.pos.y : pc.pos.y;
        const bz = pp ? pp.pos.z : pc.pos.z;
        playerFollow.position.set(
          bx + (pc.pos.x - bx) * alpha,
          by + (pc.pos.y - by) * alpha,
          bz + (pc.pos.z - bz) * alpha,
        );
        const boundaryDistance = sceneBuilder.updatePlayerPosition(
          playerFollow.position.x,
          playerFollow.position.y,
          playerFollow.position.z,
        );
        const boundaryWarning = sceneBuilder.boundaryWarning;
        if (boundaryWarning) {
          runtime.hud.updateBoundaryProximity(
            boundaryDistance,
            boundaryWarning.warnDistance,
            boundaryWarning.warningNotification,
          );
        }
        // The chase rig follows the same interpolated ship the view draws — as
        // one orientation FRAME (nose + replicated up), never as heading and
        // pitch lerped independently, whose coordinate scales blow up near the
        // poles. `chase.yawLag`/`pitchLag` inside the rig do the smoothing.
        const fp = pp ?? pc;
        interpolateFrame(fp.heading, fp.pitch, fp.up, pc.heading, pc.pitch, pc.up, alpha, chaseFrameScratch);
        tacticalCamera.setChaseFrame(chaseFrameScratch.heading, chaseFrameScratch.pitch, chaseFrameScratch.up);
      }
      // After the chase frame, not instead of it: the pursuit rig keeps being
      // fed through the whole sequence so the cut back at control-return is
      // already pointing the right way. Runs on a null `pc` too — a dead player
      // has no sequence, and that is how the shot gets torn down.
      const { killCam, matchFilm } = runtime;
      // One film at a time: the opening and the end of a match go before the others.
      const filmed = !simPaused && matchFilm.update(cur, Math.min(dtMs, 100), engine.getAspectRatio(tacticalCamera.camera));
      if (!simPaused && !filmed) killCam.update(prev, cur, alpha, dtMs, engine.getAspectRatio(tacticalCamera.camera));
      if (!mission?.filming && !filmed) runtime.launchCinematic.update(pc, playerFollow.position, dtMs, pc && runtime.viewManager.carriers?.deckOf(pc.team));
      const respawn = runtime.session.sim.world.gamemode.respawn;
      const waiting = killCam.deadSec !== null && respawn.enabled && cur.phase === "live";
      runtime.hud.setRespawnWait(waiting ? respawn.delay - killCam.deadSec! : null);
      if (afterKillCam && !killCam.playing) {
        killCam.stop();
        afterKillCam();
        afterKillCam = null;
      }

      // Consume this frame's sim events, then render dynamic views + markers + HUD.
      const events = runtime.session.drainFrameEvents();
      // Match-end telemetry (§11 6.8). This event is the one point where offline
      // and online converge: offline it comes from the local ArenaSimulation,
      // online from the server's `simEvent` broadcast, and both land in this
      // same per-frame array. Hooking the results-screen buttons instead would
      // miss every player who closes the tab on the results screen.
      if (events.some((ev) => ev.type === "matchEnded")) {
        void telemetry.endMatch({ qualityTier: quality.currentTier, deviceProbe: quality.deviceProbe });
      }
      killCam.consumeEvents(events);
      matchFilm.consumeEvents(events);
      runtime.hud.holdOutcome(killCam.playing || matchFilm.ending);
      runtime.viewManager.setFilmed(killCam.subject);
      runtime.viewManager.consumeEvents(events, cur);
      runtime.hud.consumeEvents(events);
      mission?.consumeEvents(events, tutorial?.defendId ?? null);
      tutorial?.consumeEvents(events);
      runtime.audioFeedback.consumeEvents(events);
      // Channelling weapons have no per-shot event to react to, so their looping
      // sound is driven off the same replicated `channeling` flag the beam mesh
      // is drawn from — see AudioFeedback.syncChannels. Paused, the flag is
      // frozen mid-beam, so the loops are ended rather than left droning behind
      // the settings overlay.
      if (simPaused) runtime.audioFeedback.stopChannels();
      else runtime.audioFeedback.syncChannels(cur.ships);
      runtime.audioFeedback.syncEngine(simPaused ? null : (pc ?? null), dtMs);
      runtime.screenShake.consumeEvents(events);
      runtime.session.clearFrameEvents();

      runtime.screenShake.update(dtMs);
      // Flags are coloured by allegiance, so the view needs to know whose side
      // the camera is on before it builds one.
      runtime.viewManager.setPlayerTeam(runtime.session.playerTeam);
      runtime.viewManager.render(prev, cur, alpha, dtMs);
      runtime.viewManager.updateMvp(dtMs);
      runtime.hud.update(cur, prev, dtMs, alpha);
      runtime.netOverlay?.update();
      runtime.botOverlay?.update();
      quality.sampleFrame(engine.getFps(), dtMs);
      telemetry.sampleFrame(dtMs);
    }
    // The tutorial ticks on every frame, in or out of a match: its menu-stage
    // steps (open the hangar, fit a module, read the shop) have no sim to read.
    // After the HUD, because a step that spawns a ship replaces the session's
    // current snapshot and every widget above has already read this frame's.
    // Clamped, because the first frame of a match carries the whole load behind it
    // and a camera shot measured in seconds would be over before it was seen.
    const stageMs = simPaused ? 0 : Math.min(dtMs, 100);
    tutorial?.update(stageMs, runtime?.session.curSnapshot, runtime?.session.prevSnapshot);
    if (runtime && !simPaused) mission?.update(stageMs, runtime.session, tutorial);
    tacticalCamera.update(dtMs / 1000);
    scene.render();
  }

  // A single throwing frame must never silently kill the render loop (the
  // canvas would stay black-cleared while the DOM HUD looks alive). Log,
  // surface once, and keep rendering.
  //
  // But "keep rendering" was not what happened: `scene.render()` is the LAST
  // statement of `renderFrame`, so anything throwing above it — a view, the
  // HUD, an overlay, the tutorial, the camera — skipped the render entirely and
  // the 3D froze on its last frame forever while the page stayed alive. The
  // only signal was `runtime?.hud.showToast`, and `runtime` is null on the menu
  // AND in the hangar, i.e. on exactly the two screens reported black. So:
  // re-attempt the render itself, and escalate if it keeps happening.
  let frameErrorShown = false;
  let consecutiveFrameErrors = 0;
  engine.runRenderLoop(() => {
    try {
      renderFrame();
      consecutiveFrameErrors = 0;
    } catch (err) {
      consecutiveFrameErrors += 1;
      log.error("render frame failed", err);
      // The frame's per-frame updates are lost either way; the PICTURE need not
      // be. A bare render still draws the scene as it last stood.
      try {
        scene.render();
      } catch (renderErr) {
        log.error("bare scene.render() also failed", renderErr);
      }
      if (!frameErrorShown) {
        frameErrorShown = true;
        runtime?.hud.showToast("Display problem — if it persists, reload the page");
      }
      if (consecutiveFrameErrors === 30) {
        onBlackVerdict(
          `renderFrame threw on ${consecutiveFrameErrors} consecutive frames: ${String(err)}`,
          "stalled",
        );
      }
    }
  });
  // The heartbeat's short "never ticked" window opens NOW — measured from
  // scene-attach it fired a false stall error on essentially every boot,
  // because the awaited boot work above legitimately holds the loop back.
  heartbeat.loopStarted();

  // A renderer can come up healthy and still show the player nothing but black
  // (owner reports 2026-08-23). Every `localStorage` touch below is wrapped:
  // `setItem` throws in private mode, over quota, and under blocked storage —
  // and the throw used to happen AFTER the guard had already disarmed, then
  // propagated through `scene.render()` into the frame catch and was reduced to
  // a toast. Verdict lost, guard already off, nothing on screen.
  const store = (key: string, value: string): boolean => {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (error) {
      log.error("could not persist the black-canvas remedy", { key, error });
      return false;
    }
  };
  const stored = (key: string): string | null => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  /** Reload WITHOUT the query string: `?renderer=webgpu` outranks localStorage
   *  at boot, so `location.reload()` would restore the very thing being fixed
   *  and loop forever, leaving the later rungs unreachable. */
  const reloadClean = (): void => {
    const url = new URL(window.location.href);
    url.searchParams.delete("renderer");
    window.location.replace(url.toString());
  };

  const banner = (headline: string, detail: string): void => {
    const el = document.createElement("div");
    el.style.cssText =
      "position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;" +
      "max-width:92vw;padding:10px 16px;background:#2a0f12;border:1px solid #8a3a3a;" +
      "color:#e58f8f;font:12px/1.5 monospace;pointer-events:none;white-space:pre-wrap;";
    // The build id makes a stale shell announce itself: "I reloaded and nothing
    // changed" and "the fix does not work" are otherwise indistinguishable.
    el.textContent = `${headline}\nbuild ${buildId()} — ${detail}\n${diag?.line() ?? composeDiagLine(diagSources)}`;
    // `document.body` can legitimately be null this early.
    (document.body ?? document.documentElement).append(el);
  };

  /**
   * Escalation. Routed on the verdict's KIND, because the remedies are not
   * interchangeable: swapping renderers cannot fix a CSS stacking bug, and
   * lowering the quality tier cannot fix a render loop that is not running.
   *
   *   present (frames are a bare clear) → webgl → low tier → known-good reset
   *   occluded / stalled / unsamplable / no-active-meshes → say so, precisely
   */
  onBlackVerdict = (reason, kind) => {
    const gpu = startupWebglRenderer ?? "unknown GPU";
    log.error(`black canvas verdict [${kind}]: renderer=${actualRenderer} gpu=${gpu} (${reason})`);
    diag?.refresh();

    if (kind !== "present") {
      // None of these are renderer problems, so none of them get a renderer
      // remedy. Naming the actual mechanism is the whole value here.
      banner(`3D DISPLAY FAILED — ${kind}`, `${reason}. GPU: ${gpu}.`);
      return;
    }

    // Rung 1: the WebGPU present path. GATED on its own key — the original
    // wrote AUTO_FALLBACK_KEY but never read it, so with `?renderer=webgpu` in
    // the URL this rung reloaded forever and rungs 2 and 3 were unreachable.
    if (actualRenderer === "webgpu" && stored(AUTO_FALLBACK_KEY) !== "armed-and-fired") {
      if (store("spacearena.renderer", "webgl") && store(AUTO_FALLBACK_KEY, "armed-and-fired")) {
        reloadClean();
        return;
      }
    }
    // Rung 2: the expensive shader permutations.
    if (stored(AUTO_SAFE_QUALITY_KEY) !== "armed-and-fired") {
      if (store(AUTO_SAFE_QUALITY_KEY, "armed-and-fired") && store(QUALITY_STORAGE_KEY, "low")) {
        reloadClean();
        return;
      }
    }
    // Rung 3: a stale service worker, a sticky URL param, or display state the
    // earlier rungs themselves wrote and nothing ever clears. One shot ever.
    //
    // The one-shot marker CANNOT live in storage alone: under blocked/private
    // storage `store()` fails, so rungs 1 and 2 fall straight through, the
    // marker never persists, `stored(NUKED_KEY)` reads null on every boot and
    // this rung reloads forever. `nukeToKnownGood` stamps `?nuked=` on the URL
    // it reloads to, and `reloadClean` preserves it — so the URL is the marker
    // that survives exactly the case storage does not.
    const nukedBefore =
      stored(NUKED_KEY) !== null || new URLSearchParams(window.location.search).has("nuked");
    if (!nukedBefore) {
      void nukeToKnownGood().then((fired) => {
        if (!fired) banner("3D DISPLAY FAILED", `${reason} GPU: ${gpu}.`);
      });
      return;
    }
    // Rung 4: own up ON SCREEN. A player staring at a void has no way to
    // connect it to a setting, and a screenshot of this banner — which now
    // carries the build id and the whole diagnostic line — is a complete bug
    // report.
    banner(
      "3D DISPLAY FAILED",
      `renderer ${actualRenderer}, quality already lowered, settings already reset. GPU: ${gpu}. ${reason}`,
    );
  };

  blackGuard = armBlackCanvasGuard(scene, canvas, (reason, kind) => onBlackVerdict(reason, kind));

  // Editor host capabilities. Built unconditionally (not DEV-gated) because the
  // designer shell uses these scene/camera hooks for its 3D viewport in every
  // build; only the F10 shell binding below stays DEV-only.
  //
  // TEMPORARY(designer-access): remove with the settings-screen designer button.
  // `openDesigner()` also sits outside the DEV gate for one reason only — the
  // designer authors from a phone, which has no F10 key, and reaches the shell
  // through the settings screen. Re-gating it (and deleting the settings
  // button) is the whole rollback. The editor modules stay behind a dynamic
  // import in both builds, so nothing of the editor enters the initial payload
  // (tools/bundle-budget.ts gates exactly that). The dev-server save endpoints
  // (/__editor/*) do not exist in a production build: the button is for looking
  // at the UI, not for authoring against it.
  let editorShell: import("./editor/EditorShell.js").EditorShell | null = null;
  /** Arena the editor last staged via `rebuildArena(id)`, if it differs from the game's. */
  let editorArenaId: string | null = null;
  const editorHost = {
    scene,
    configService,
    bus,
    pauseSim: () => {
      setSimPaused(true);
      tacticalCamera.setEditorMode(true);
    },
    resumeSim: () => {
      setSimPaused(false);
      tacticalCamera.setEditorMode(false);
      tacticalCamera.follow(playerFollow);
      // The Quality panel writes `sa.quality` directly — pick up whatever the
      // dev changed while the editor was open (5.8 store owns the rest).
      userSettings.refresh();
      // The Map tool may have staged a different arena than the one the game
      // was on; the sim/minimap still read `currentArenaId`, so the scene must
      // return to it or a resumed match plays over the wrong floor and skybox.
      const gameArena = currentArenaId ?? FALLBACK_ARENA_ID;
      if (editorArenaId !== null || currentArenaId !== null) stageArena(gameArena, currentModeId);
      editorArenaId = null;
    },
    rebuildArena: (arenaId?: string, onlyIfStale?: boolean) => {
      // The Map tool passes the arena it is editing — which is not necessarily
      // the arena the last match played (`currentArenaId`); without the
      // override, switching maps in the editor kept the old floor and skybox.
      const id = arenaId ?? currentArenaId ?? FALLBACK_ARENA_ID;
      editorArenaId = arenaId ?? null;
      // As authored, without what a mode makes of it.
      if (!onlyIfStale) stagedArenaId = null;
      stageArena(id, null);
      // GLB props/terrain for a never-played arena are not in the registry yet.
      void preloadArenaModels(preloadAssets, configService, id);
    },
    // The editor takes over the canvas: the live match (HUD, entity views) is
    // hidden so nothing of the running game shows through behind the editor's
    // own stage. `runtime` is null on the menu screens — nothing to hide then.
    setGameVisible: (visible: boolean) => {
      hudRoot.style.display = visible ? "" : "none";
      // Menu/auth/hangar screens are body-level overlays — hide them too or
      // they float over the editor viewport (editor.css targets this class).
      document.body.classList.toggle("sa-editor-open", !visible);
      runtime?.viewManager.setVisible(visible);
      runtime?.botOverlay?.setSuppressed(!visible);
      // The menu's diorama is not a DOM overlay: it owns the scene's CAMERA,
      // environment texture and clear colour, and parks a hull at the origin.
      // Left up, the editor's own stage renders through the menu's camera with
      // the menu's ship standing in the middle of it.
      setMenuDiorama(visible && isMenuVisible());
    },
    setArenaVisible: (visible: boolean) => {
      sceneBuilder.setVisible(visible);
    },
    setSpawnMarkersForced: (forced: boolean) => {
      sceneBuilder.setSpawnMarkerOverride(forced ? true : null);
    },
    setPropPickingForced: (forced: boolean) => {
      sceneBuilder.setPropPickingOverride(forced);
    },
    launchPlaytest: async (arenaId: string, gamemodeId: string) => {
      const arena = configService.get("arena", arenaId);
      const mode = configService.get<GamemodeConfig>("gamemode", gamemodeId);
      if (!arena || !mode) throw new Error("Playtest arena or gamemode is missing");
      const validation = arenaSchema.safeParse(arena);
      if (!validation.success) throw new Error(validation.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      editorShell?.close();
      matchLoading.showPending("Building editor playtest");
      try {
        const session = new GameSession(configService, arenaId, gamemodeId, 1);
        await prepareSessionArena(session);
        await matchLoading.dismiss();
        activateSession(session, { kind: "tutorial" });
      } catch (error) {
        abandonLaunch();
        throw error;
      }
    },
    suspendCameraGestures: (suspended: boolean) => {
      tacticalCamera.setGesturesSuspended(suspended);
    },
  };

  /**
   * Open (or close) the Constellation designer shell. One entry point for both
   * the DEV F10 key and the temporary settings-screen button; the shell and its
   * late-registered panels are built once and toggled after that.
   */
  async function openDesigner(): Promise<void> {
    const [{ EditorShell }, { ModuleEditor }, { ShipManagerModules }] = await Promise.all([
      import("./editor/EditorShell.js"),
      import("./editor/ModuleEditor.js"),
      import("./editor/ShipManagerModules.js"),
    ]);
    if (!editorShell) {
      editorShell = new EditorShell(editorHost);
      editorShell.registerPanel("Modules", (host, report) => new ModuleEditor(host, report));
      editorShell.registerPanel("Ships", (host, report) => new ShipManagerModules(host, report));
    }
    editorShell.toggle();
  }

  if (import.meta.env.DEV) {
    window.addEventListener("keydown", (event) => {
      if (event.key !== "F10" || event.repeat) return;
      event.preventDefault();
      void openDesigner();
    });
    (window as unknown as Record<string, unknown>)["__debug"] = {
      scene,
      engine,
      sceneBuilder,
      assets: preloadAssets,
      tacticalCamera,
      configService,
      get session() {
        return runtime?.session;
      },
      get viewManager() {
        return runtime?.viewManager;
      },
      get hud() {
        return runtime?.hud;
      },
      get botOverlay() {
        return runtime?.botOverlay;
      },
      lobby,
      settingsScreen,
      userSettings,
      openSettings,
      quality,
      audio,
      get audioFeedback() {
        return runtime?.audioFeedback;
      },
      get tutorial() {
        return tutorial;
      },
      get screenShake() {
        return runtime?.screenShake;
      },
      startMatch: startOnlineMatch,
      meshCount: () => scene.meshes.length,
      /**
       * Manually drive one render frame (sim tick + HUD/view sync) without
       * relying on `requestAnimationFrame`, which browsers suspend for
       * hidden/uncomposited tabs. Handy for headless verification.
       */
      forceFrame: (dtMs = 33) => renderFrame(dtMs),
    };
  }

  // ResizeObserver, not window "resize": the canvas can change size without a
  // window resize (late CSS, devtools/pane layout, mobile URL bar), and an
  // engine created before layout settles would otherwise keep its 300×150
  // default buffer forever.
  /**
   * Hardware scaling has EXACTLY ONE owner: `QualityManager`. `engine.resize()`
   * multiplies the level behind its back, so applying the DPR correction and
   * then resizing applied it twice — and `setSize` truncates with `width | 0`,
   * so a level that drifts high enough produces a 0×0 backing store, which is
   * both an invisible canvas and an unsamplable one.
   *
   * The invariant afterwards is the load-bearing part: the driver silently
   * CLAMPS an over-large buffer (measured on this machine: an 11250×4387
   * request clamped to 9223 wide presented pure RGB(0,0,0), while 9000×3510
   * presented fine). Nothing noticed. Now a clamp is detected and backed off.
   */
  const resizeToLayout = (): void => {
    // A move between displays changes devicePixelRatio; the tier's DPR cap and
    // scaling multiplier have to be re-applied against the new value.
    quality.refreshDevicePixelRatio(window.devicePixelRatio || 1);
    for (let attempt = 0; attempt < 4; attempt++) {
      engine.resize();
      const rw = engine.getRenderWidth();
      const rh = engine.getRenderHeight();
      if (rw >= 1 && rh >= 1 && rw === canvas.width && rh === canvas.height) return;
      const level = engine.getHardwareScalingLevel();
      log.warn("drawing buffer does not match the canvas — backing off hardware scaling", {
        renderSize: `${rw}x${rh}`,
        canvas: `${canvas.width}x${canvas.height}`,
        client: `${canvas.clientWidth}x${canvas.clientHeight}`,
        level,
      });
      // Fewer pixels: too large gets clamped, too small truncates to zero.
      engine.setHardwareScalingLevel(rw < 1 || rh < 1 ? Math.max(0.25, level / 2) : level * 1.5);
    }
    log.error("could not reconcile the drawing buffer with the canvas size", {
      renderSize: `${engine.getRenderWidth()}x${engine.getRenderHeight()}`,
      canvas: `${canvas.width}x${canvas.height}`,
    });
  };

  const resizeObserver = new ResizeObserver(() => {
    resizeToLayout();
    // This callback is the ONLY thing that can invalidate the HUD's cached CSS
    // size, so it is also the only place that re-reads it.
    refreshCanvasCssSize();
    // Orientation drives the chase camera's default distance (the authored
    // landscapeRadiusScale) — same width>height rule the HUD layout uses.
    tacticalCamera.setLandscapeOrientation(canvasCssW > canvasCssH);
    if (mvpStaged) applyMvpStageOffset();
  });
  resizeObserver.observe(canvas);
  resizeToLayout();
  // SEED, and it is load-bearing: the render loop is already running by this
  // line, and the ResizeObserver's first callback does not arrive until after
  // the current task yields. A cache left at 0 until then makes `project()`
  // refuse every marker, so the HUD would come up blank for the opening frames.
  // Nothing between `runRenderLoop` above and here may await.
  refreshCanvasCssSize();
  tacticalCamera.setLandscapeOrientation(canvasCssW > canvasCssH);

  window.addEventListener("beforeunload", () => {
    tutorialOverlay?.dispose();
    runtime?.dispose();
    music.dispose();
    audio.dispose();
    settingsScreen.dispose();
    userSettings.dispose();
    hangar?.dispose();
    hangarModelQueue.dispose();
    matchLoading.dispose();
    sceneBuilder.dispose();
    tacticalCamera.dispose();
    quality.dispose();
  });
}


// The boot screen is static markup in index.html, so it is already on screen by
// the time this module runs — adopting it here only hands it a driver. A boot
// that throws leaves the panel up with the reason on it: a blank page is the one
// outcome that tells the player nothing at all.
// iOS ignores the viewport zoom flags in browser tabs, so install the gesture
// guards before the boot screen can receive a touch.
installTouchGuards();
const bootScreen = BootScreen.attach();
bootstrap(bootScreen).catch((err) => {
  log.error("bootstrap failed", err);
  bootScreen?.fail(err instanceof Error ? err.message : "unknown error — see console (F12)");
});
