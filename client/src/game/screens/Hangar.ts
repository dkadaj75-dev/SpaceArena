import type { Scene } from "@babylonjs/core";
import {
  createLogger,
  playerShips,
  type ConfigService,
  type HardpointMap,
  type ModuleConfig,
  type ShipConfig,
  type ThemeConfig,
  type UpgradeConfig,
  type UpgradeLevels,
  type UpgradeTrackName,
} from "@space-arena/shared";
import type { AssetRegistry } from "../../core/AssetRegistry.js";
import type { AuthService } from "../../core/AuthService.js";
import type { ModelLoadQueue } from "../../core/modelLoadQueue.js";
import { allHangarShipJobs, hangarPriorityJobs } from "../hangarAssetPreload.js";
import { HangarApi, HangarRefreshScope, type ApiShip } from "../HangarApi.js";
import { fitFigures, moduleChoices, slotName, statsOnShip } from "../hangarDeck.js";
import {
  buildHardpointMap,
  fittedModuleIdsOf,
  slotsFromDefaultFitting,
  slotsFromHardpointMap,
  type HangarSlot,
} from "../hangarFitting.js";
import { hangarSplit } from "../hangarLayout.js";
import { mainShipId, saveMainLoadout, setMainShipId } from "../hangarSelection.js";
import { buyAndEquipSkin, hangarSkinEntries } from "../hangarSkins.js";
import type { ModuleStat } from "../moduleSummary.js";
import { computeStatPanel, type HangarStatPanel } from "../hangarStats.js";
import { loadLocalLoadout, saveLocalLoadout } from "../offlineFittings.js";
import { STARTER_SHIP_ID } from "../offlineOwnership.js";
import type { OwnershipStore } from "../ownershipStore.js";
import type { ParticleQuality } from "../ShipSocketRig.js";
import { priceLabel, shipPrice } from "../shopModel.js";
import type { TacticalCamera } from "../TacticalCamera.js";
import { designTokenCssVars } from "../themeTokens.js";
import {
  button,
  el,
  fillSlotTile,
  hardpointMark,
  moduleCard,
  moduleDetail,
  skinCard,
  specCell,
  upgradeRow,
  type HangarMark,
} from "./hangarParts.js";
import { HangarStage } from "./HangarStage.js";
import { injectHangarStyle } from "./hangarStyle.js";

const log = createLogger("Hangar");

/**
 * Which ship was last on show, for this session only. The hangar opens on the
 * ship you FLY; stepping out to the shop and back comes back to where you were.
 */
const SS_BROWSE = "hangar.browseShipId";
const UPGRADE_LABELS: Readonly<Record<UpgradeTrackName, string>> = { hull: "Hull", engine: "Engine", energy: "Power cells" };
const NO_UPGRADES: UpgradeLevels = { hull: 0, engine: 0, energy: 0 };
/** How far a marker's label stands off the ship, and how much room one label takes, in pixels. */
const MARK_REACH_PX = 30;
const MARK_LABEL_PX = 38;
/** Air between the ship and what lies above and below it, and at the sides of its window. */
const STAGE_AIR_PX = 16;
const STAGE_SIDE_SHARE = 0.05;
/** How near a tap has to be to a hardpoint to mean it. */
const TAP_REACH_PX = 90;

const TABS = [["modules", "Modules"], ["paint", "Paint"], ["upgrades", "Upgrades"]] as const;
type Tab = (typeof TABS)[number][0];

export interface HangarOptions {
  scene: Scene;
  configs: ConfigService;
  auth: AuthService;
  camera: TacticalCamera;
  /** The one authority on what may be flown and fitted, and the path every purchase takes. */
  ownership: OwnershipStore;
  /** Resolves once the account's ownership has been read. */
  ownershipReady: () => Promise<void>;
  assets: AssetRegistry;
  models: ModelLoadQueue;
  /** Emitter budget for the ship on show: the hangar honours the same quality tier as a match. */
  particles?: ParticleQuality;
  onClose: () => void;
  /** Take the pilot to the shop's modules, or to one of them. */
  onShop: (moduleName?: string) => void;
  /** A module was fitted, swapped or taken out. The tutorial listens: it teaches this screen. */
  onLoadoutChanged?: () => void;
}

/**
 * The hangar: the ship on one side, its fitting on the other.
 *
 * Every mount is a marker ON the ship and a tile in the panel, and one of them is
 * always chosen; under the tiles is everything that fits it. Tapping a module puts
 * it on the ship at once, in front of the pilot, with what it changed underneath.
 *
 * Fitting IS saving (owner 2026-08-22): each ship has one loadout, written on every
 * change, to the server when signed in and to this browser when not. Browsing other
 * ships never changes which one is flown; only "Fly this ship" does.
 */
export class Hangar {
  private readonly root = el("div", "hangar-overlay game-screen");
  private readonly stage: HangarStage;
  private readonly configs: ConfigService;
  private readonly auth: AuthService;
  private readonly ownership: OwnershipStore;
  private readonly api: HangarApi;
  private readonly unsubscribe: (() => void)[];

  // Over the ship.
  private readonly stageEl = el("div", "hangar-stage");
  private readonly marksEl = el("div", "hangar-marks");
  private readonly switchEl = el("div", "hangar-switch");
  private readonly nameEl = el("div", "hangar-ship");
  private readonly actionEl = el("div", "hangar-stage-action");
  private readonly loaderEl = el("div", "hangar-preview-loading", "LOADING SHIP");
  private readonly detailEl = el("div", "hangar-detail");
  private readonly specsEl = el("div", "hangar-specs");
  private readonly readoutEl = el("div", "hangar-readout");
  private readonly arrows: HTMLButtonElement[];
  private loadingOverlay: HTMLElement | null = null;
  /** The ships have loaded: from here on, what is chosen is staged. */
  private ready = false;
  // The panel.
  private readonly panelEl = el("div", "hangar-panel");
  private readonly tabsEl = el("div", "hangar-tabs");
  private readonly bodyEl = el("div", "hangar-body");
  private listEl: HTMLElement | null = null;
  /** What the list shows, so that one which is only refreshed keeps the pilot's place in it. */
  private listKey = "";
  /** By slot index; the marks only for the hardpoints, which are the ones that can be seen. */
  private tiles: HTMLButtonElement[] = [];
  private readonly marks = new Map<number, HangarMark>();
  private cards: HTMLButtonElement[] = [];

  private readonly ships: ShipConfig[];
  private shipIndex = 0;
  private slots: HangarSlot[] = [];
  private selected = 0;
  private tab: Tab = "modules";
  /** The fit when this slot was chosen: the BEFORE that everything tried in it is compared with. */
  private before: (string | null)[] = [];
  /** A module the pointer rests on, not fitted. */
  private considered: string | null = null;
  private busy = false;
  private error = "";

  private apiShips: ApiShip[] = [];
  /** The signed-in pilot's loadouts by ship, as last read. */
  private serverLoadouts = new Map<string, HardpointMap>();
  private readonly refreshScope = new HangarRefreshScope();
  /** Bumped by every visit, so an answer meant for the last one is dropped. */
  private visit = 0;
  /** Bumped when the pilot changes ship or fit: a slower answer from the server must not undo that. */
  private edits = 0;

  constructor(parent: HTMLElement, private readonly options: HangarOptions) {
    const { scene, configs, auth, ownership, camera, assets, models, particles } = options;
    this.configs = configs;
    this.auth = auth;
    this.ownership = ownership;
    this.api = new HangarApi(auth);
    this.ships = playerShips(configs).sort((a, b) => a.id.localeCompare(b.id));
    this.stage = new HangarStage(scene, configs, assets, models, camera, particles);
    this.stage.onFrame = () => this.placeMarks();
    this.stage.onLoading = (loading) => { this.loaderEl.hidden = !loading; };
    this.stage.onTap = (x, y) => this.tapShip(x, y);
    // Up close a flick turns the module, and nothing else.
    this.stage.onSwipe = (direction) => { if (this.stage.closeUp === null) this.stepShip(direction); };

    injectHangarStyle();
    for (const [name, value] of Object.entries(designTokenCssVars(configs.get<ThemeConfig>("theme", "theme.default")))) {
      this.root.style.setProperty(name, value);
    }
    this.arrows = [this.arrow(-1), this.arrow(1)];
    this.loaderEl.setAttribute("role", "status");
    this.loaderEl.hidden = true;
    this.readoutEl.append(this.detailEl, this.specsEl);
    this.nameEl.setAttribute("aria-live", "polite");
    this.switchEl.append(this.arrows[0]!, this.nameEl, this.arrows[1]!);
    this.stageEl.append(
      this.marksEl, this.loaderEl, this.switchEl, this.actionEl,
      button("hangar-whole", "‹ Whole ship", () => this.lookAt(null)),
      this.readoutEl,
    );
    this.panelEl.append(this.tabsEl, this.bodyEl);
    this.root.append(this.stageEl, this.panelEl);
    this.root.style.display = "none";
    parent.append(this.root);

    this.unsubscribe = [
      auth.onChange(() => { if (this.isOpen) void this.refreshFromServer(); }),
      // A purchase or a paint reaches the ship from the ledger, wherever it was made.
      ownership.onChange(() => { if (this.isOpen) this.restage(); }),
    ];
  }

  private arrow(delta: -1 | 1): HTMLButtonElement {
    const node = button(`hangar-stage-arrow ${delta < 0 ? "prev" : "next"}`, delta < 0 ? "‹" : "›", () => this.stepShip(delta));
    node.setAttribute("aria-label", delta < 0 ? "Previous ship" : "Next ship");
    return node;
  }

  // --- visits ------------------------------------------------------------------

  /** Showing an open hangar again would rebuild it under the pilot's hands. */
  get isOpen(): boolean {
    return this.root.style.display !== "none";
  }

  show(): void {
    // Reachable from several screens: a second show() must not stack a second visit.
    this.releaseVisit();
    this.refreshScope.invalidate();
    const visit = ++this.visit;
    // "What do I fly" is answered from the first visit on.
    if (!mainShipId() && this.ships.length > 0) {
      setMainShipId((this.ships.find((ship) => ship.id === STARTER_SHIP_ID) ?? this.ships[0]!).id);
    }
    this.error = "";
    this.busy = false;
    this.ready = false;
    this.tab = "modules";
    this.root.style.display = "";
    this.stage.open();
    this.showLoading();
    window.addEventListener("resize", this.layOut);
    window.addEventListener("orientationchange", this.layOut);
    window.addEventListener("keydown", this.onKey);
    this.choose(this.openingShipIndex());
    this.renderStage();
    this.renderPanel();
    this.layOut();
    void this.revealWhenLoaded(visit);

    const edits = this.edits;
    void this.refreshFromServer().then((applied) => {
      // The server's copy of this loadout, unless the pilot has already moved on.
      if (!applied || this.visit !== visit || this.edits !== edits) return;
      this.slots = this.slotsFor(this.ship());
      this.before = fittedModuleIdsOf(this.slots);
      this.persistSelection();
      this.restage();
    });
  }

  hide(): void {
    this.refreshScope.invalidate();
    this.visit++;
    this.root.style.display = "none";
    this.loadingOverlay?.remove();
    this.loadingOverlay = null;
    this.releaseVisit();
    this.stage.close();
  }

  private releaseVisit(): void {
    window.removeEventListener("resize", this.layOut);
    window.removeEventListener("orientationchange", this.layOut);
    window.removeEventListener("keydown", this.onKey);
    this.stage.abandonSlide();
  }

  dispose(): void {
    if (this.isOpen) this.hide();
    for (const stop of this.unsubscribe) stop();
    this.stage.dispose();
    this.root.remove();
  }

  private readonly onKey = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && this.stage.closeUp !== null) this.lookAt(null);
  };

  /** Share the screen out again: on opening, on a resize, and when a phone is turned. */
  private readonly layOut = (): void => {
    const { landscape, panelPx, stage } = hangarSplit(window.innerWidth || 1, window.innerHeight || 1);
    this.root.classList.toggle("stacked", !landscape);
    this.root.classList.toggle("small", !landscape || window.innerHeight < 520);
    this.root.style.setProperty("--hg-size", `${panelPx}px`);
    const width = this.stageEl.clientWidth || 1;
    const height = this.stageEl.clientHeight || 1;
    this.stage.setView(stage, width / height, {
      top: (this.switchEl.offsetTop + this.switchEl.offsetHeight + STAGE_AIR_PX) / height,
      bottom: (height - this.readoutEl.offsetTop + STAGE_AIR_PX) / height,
      sides: STAGE_SIDE_SHARE,
    });
  };

  private showLoading(): void {
    this.loadingOverlay?.remove();
    const overlay = el("div", "hangar-loading-overlay");
    overlay.setAttribute("role", "status");
    const box = el("div", "hangar-loading-panel");
    box.append(el("i"), el("strong", "", "PREPARING YOUR HANGAR"), el("span", "", "Rolling out your ships"));
    overlay.append(box);
    this.loadingOverlay = overlay;
    this.root.append(overlay);
  }

  /** The ships the pilot owns load first; the rest follow in the background. */
  private async revealWhenLoaded(visit: number): Promise<void> {
    try {
      await this.options.ownershipReady();
      if (this.visit !== visit) return;
      await Promise.all([
        this.options.models.loadBlocking(hangarPriorityJobs(this.configs, this.ownership.ownedShips())),
        this.stage.furnished(),
      ]);
      if (this.visit !== visit) return;
      for (const job of allHangarShipJobs(this.configs)) void this.options.models.enqueue(job);
    } catch (error) {
      log.warn("hangar ships failed to load", error);
    }
    if (this.visit !== visit) return;
    this.ready = true;
    this.restage();
    this.stage.frame();
    await this.stage.drawn();
    if (this.visit !== visit) return;
    this.loadingOverlay?.remove();
    this.loadingOverlay = null;
  }

  // --- the account ---------------------------------------------------------------

  private get signedIn(): boolean {
    return this.auth.getState().status === "authed";
  }

  /** Loadouts and upgrade levels as the server has them. False when this answer is no longer wanted. */
  private async refreshFromServer(): Promise<boolean> {
    const { token, signal } = this.refreshScope.begin();
    const current = (): boolean => this.isOpen && this.refreshScope.isCurrent(token, signal);
    if (!this.signedIn) {
      this.apiShips = [];
      this.serverLoadouts.clear();
      this.setBusy(false);
      return true;
    }
    this.setBusy(true);
    try {
      const [ships, fittings] = await Promise.all([this.api.ships(signal), this.api.fittings(signal)]);
      if (!current()) return false;
      this.apiShips = ships.ships;
      this.serverLoadouts = new Map(fittings.fittings.map((fitting) => [fitting.ship_id, fitting.hardpointMap]));
      this.error = "";
      // A match predicts with these levels, so a purchase must reach it at once.
      this.persistSelection();
      return true;
    } catch (err) {
      if (!current()) return false;
      this.error = messageOf(err, "Failed to load hangar data");
      log.warn("refreshFromServer failed", err);
      return false;
    } finally {
      if (current()) {
        this.setBusy(false);
        this.renderPanel();
      }
    }
  }

  /** While the account is being read or changed, nothing on the screen may change it as well. */
  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.bodyEl.inert = busy;
    this.actionEl.inert = busy;
    this.syncArrows();
  }

  /** Run a purchase or a choice of paint, and say so when it is refused. */
  private async account(change: () => Promise<void>, refused: string): Promise<void> {
    if (this.busy) return;
    const visit = this.visit;
    this.error = "";
    this.setBusy(true);
    try {
      await change();
    } catch (err) {
      this.error = messageOf(err, refused);
    }
    if (this.visit !== visit) return;
    this.setBusy(false);
    this.renderStage();
    this.renderPanel();
  }

  private upgrades(): UpgradeLevels {
    return this.apiShips.find((ship) => ship.id === this.ship().id)?.upgrades ?? NO_UPGRADES;
  }

  // --- which ship ------------------------------------------------------------------

  private ship(): ShipConfig {
    return this.ships[this.shipIndex]!;
  }

  private canFly(shipId: string): boolean {
    return this.ownership.ownedShips().has(shipId);
  }

  /** The ship you fly, unless you were looking at another one a moment ago. Never one you cannot fly. */
  private openingShipIndex(): number {
    const browsed = sessionStorage.getItem(SS_BROWSE);
    const wanted = browsed && this.canFly(browsed) ? browsed : mainShipId();
    const index = this.ships.findIndex((ship) => ship.id === wanted);
    return index >= 0 ? index : Math.max(0, this.ships.findIndex((ship) => this.canFly(ship.id)));
  }

  /** Turn to another ship, on its own loadout. */
  private choose(index: number): void {
    this.shipIndex = index;
    this.edits++;
    this.slots = this.slotsFor(this.ship());
    this.selected = 0;
    this.before = fittedModuleIdsOf(this.slots);
    this.considered = null;
    sessionStorage.setItem(SS_BROWSE, this.ship().id);
    // Where this was kept before it became per session: only ever a stale answer now.
    localStorage.removeItem(SS_BROWSE);
    this.root.classList.remove("close-up");
  }

  private putOnShow(index: number): void {
    this.choose(index);
    this.stageShip();
    this.stage.frame();
    this.renderStage();
    this.renderPanel();
  }

  /** Rebuild everything around the ship as it is now: its paint, its modules, who owns it. */
  private restage(): void {
    this.stageShip();
    this.renderStage();
    this.renderPanel();
  }

  private stageShip(): void {
    // Behind the loading screen there is nothing to see yet, and the reveal does this.
    if (!this.ready) return;
    const ship = this.ship();
    this.stage.show({
      ship,
      locked: !this.canFly(ship.id),
      moduleIds: fittedModuleIdsOf(this.slots),
      cosmeticId: this.ownership.selectedCosmetic(ship.id),
    });
  }

  private stepShip(delta: -1 | 1): void {
    if (this.ships.length < 2 || this.busy || this.stage.sliding) return;
    const next = (this.shipIndex + delta + this.ships.length) % this.ships.length;
    this.stage.startSlide(delta, () => this.putOnShow(next), () => this.syncArrows());
    this.syncArrows();
  }

  private syncArrows(): void {
    for (const arrow of this.arrows) arrow.disabled = this.busy || this.stage.sliding || this.ships.length < 2;
  }

  /** The one place where looking turns into deciding. */
  private flyThis(): void {
    setMainShipId(this.ship().id);
    this.persistSelection();
    this.renderStage();
    this.sync();
  }

  // --- the loadout --------------------------------------------------------------------

  /** This ship's own loadout, or its stock fit while the pilot has never changed it. */
  private slotsFor(ship: ShipConfig): HangarSlot[] {
    const stored = this.signedIn ? (this.serverLoadouts.get(ship.id) ?? null) : loadLocalLoadout(ship.id);
    if (!stored) return slotsFromDefaultFitting(ship);
    // The family check lets a loadout from an older socket layout fall back to empty slots.
    return slotsFromHardpointMap(ship, stored, (id) => this.moduleNamed(id)?.family);
  }

  private moduleNamed(id: string | null | undefined): ModuleConfig | undefined {
    return id ? this.configs.get<ModuleConfig>("module", id) : undefined;
  }

  /** Put a module in a slot, or take out what is there. */
  private equip(index: number, moduleId: string | null): void {
    const slot = this.slots[index];
    if (!slot || slot.moduleId === moduleId) return;
    slot.moduleId = moduleId;
    this.edits++;
    this.considered = null;
    this.persistLoadout();
    this.persistSelection();
    void this.stage.fit(index, moduleId);
    this.sync();
    this.options.onLoadoutChanged?.();
  }

  /**
   * Written without waiting for the server: a pause per module would make fitting
   * feel like paperwork, and the server checks every write anyway. A refusal is
   * shown rather than silently undone.
   */
  private persistLoadout(): void {
    const ship = this.ship();
    const map = buildHardpointMap(this.slots);
    if (!this.signedIn) {
      saveLocalLoadout(ship.id, map);
      return;
    }
    this.serverLoadouts.set(ship.id, map);
    void this.api.saveLoadout(ship.id, map).catch((err: unknown) => {
      if (!this.isOpen || this.ship().id !== ship.id) return;
      this.error = messageOf(err, "Could not save this fit");
      this.renderPanel();
    });
  }

  /** Keep what a match launches with in step, but only while the ship on show is the one flown. */
  private persistSelection(): void {
    const ship = this.ship();
    if (ship.id !== mainShipId()) return;
    const known = this.apiShips.some((entry) => entry.id === ship.id);
    saveMainLoadout(ship.id, fittedModuleIdsOf(this.slots), known ? this.upgrades() : null);
  }

  // --- choosing a slot ------------------------------------------------------------------

  /** Choose a slot. Its module comes up close; choosing it again steps back. */
  private selectSlot(index: number): void {
    const slot = this.slots[index];
    if (!slot) return;
    const again = this.selected === index && this.tab === "modules";
    if (!again) {
      this.selected = index;
      this.before = fittedModuleIdsOf(this.slots);
      this.considered = null;
      this.tab = "modules";
      this.renderPanel();
    }
    this.lookAt(slot.kind === "hardpoint" && !(again && this.stage.closeUp === index) ? index : null);
  }

  private lookAt(index: number | null): void {
    if (index === null && this.stage.closeUp === null) return;
    this.stage.lookAt(index);
    this.root.classList.toggle("close-up", this.stage.closeUp !== null);
    this.sync();
  }

  /** A tap on the ship picks the nearest mount; a tap beside it steps back. */
  private tapShip(x: number, y: number): void {
    const { width, height } = this.stageEl.getBoundingClientRect();
    let nearest: number | null = null;
    let reach = TAP_REACH_PX;
    for (const index of this.marks.keys()) {
      if (!this.stage.project(index, this.spot)) continue;
      const far = Math.hypot(this.spot.x * width - x, this.spot.y * height - y);
      if (far < reach) [nearest, reach] = [index, far];
    }
    if (nearest !== null && nearest !== this.stage.closeUp) this.selectSlot(nearest);
    else if (nearest === null) this.lookAt(null);
  }

  // --- over the ship ------------------------------------------------------------------------

  private renderStage(): void {
    const ship = this.ship();
    const owned = this.canFly(ship.id);
    const dots = el("span", "hangar-ship-dots");
    dots.append(...this.ships.map((_, i) => el("i", i === this.shipIndex ? "active" : "")));
    this.nameEl.replaceChildren(
      el("strong", "hangar-ship-name", (ship.name ?? ship.id).toUpperCase()),
      el("span", "hangar-ship-class", `${ship.class} ship`.toUpperCase()),
      dots,
    );
    this.syncArrows();

    this.actionEl.replaceChildren();
    if (ship.id === mainShipId()) this.actionEl.append(el("span", "hangar-badge main", "★ ACTIVE SHIP"));
    else if (owned) this.actionEl.append(button("hangar-btn primary", "★ Fly this ship", () => this.flyThis()));

    this.marks.clear();
    this.marksEl.replaceChildren();
    if (!owned) return;
    this.slots.forEach((slot, index) => {
      if (slot.kind !== "hardpoint") return;
      const mark = hardpointMark(slot, () => this.selectSlot(index));
      this.marks.set(index, mark);
      this.marksEl.append(mark.root);
    });
  }

  private readonly spot = { x: 0, y: 0 };

  /** Every frame: each marker follows its hardpoint, with its label on the outer side of the ship. */
  private placeMarks(): void {
    // Up close there is one module to look at, and nothing may lie over it.
    if (this.marks.size === 0 || this.stage.closeUp !== null) return;
    const { clientWidth: width, clientHeight: height } = this.stageEl;
    const shown: { root: HTMLElement; left: boolean; y: number }[] = [];
    for (const [index, { root, width: label }] of this.marks) {
      const seen = this.stage.project(index, this.spot);
      const x = this.spot.x * width;
      const y = this.spot.y * height;
      root.hidden = !seen || x < 4 || y < 30 || x > width - 4 || y > height - 60;
      if (root.hidden) continue;
      root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      // On the outer side of the ship, unless the window ends there.
      const need = label + MARK_REACH_PX + 6;
      const left = x < width / 2 ? x > need : x + need > width;
      root.classList.toggle("left", left);
      shown.push({ root, left, y });
    }
    // Two labels on one side never lie on top of each other: the lower one gives way.
    shown.sort((a, b) => a.y - b.y);
    const free = { left: -Infinity, right: -Infinity };
    for (const { root, left, y } of shown) {
      const side = left ? "left" : "right";
      const drop = Math.max(0, free[side] - y);
      free[side] = y + drop + MARK_LABEL_PX;
      root.style.setProperty("--drop", `${drop.toFixed(1)}px`);
      root.style.setProperty("--reach", `${Math.hypot(drop, MARK_REACH_PX).toFixed(1)}px`);
      root.style.setProperty("--lean", `${(Math.atan2(drop, MARK_REACH_PX) * (left ? -1 : 1)).toFixed(3)}rad`);
    }
  }

  private statsOf(moduleIds: readonly (string | null)[]): HangarStatPanel {
    return computeStatPanel(this.ship(), this.configs, { upgradeLevels: this.upgrades(), fittedModuleIds: moduleIds });
  }

  /** What the fit is worth: before this slot was touched, and as it is or would be now. */
  private syncSpecs(): void {
    const after = fittedModuleIdsOf(this.slots);
    if (this.considered !== null) after[this.selected] = this.considered;
    const base = this.statsOf(this.before);
    const changed = after.some((id, i) => id !== this.before[i]) ? this.statsOf(after) : null;
    this.specsEl.replaceChildren(...fitFigures(base, changed).map(specCell));

    const module = this.moduleNamed(this.considered ?? this.slots[this.selected]?.moduleId);
    const detail = this.tab === "modules" && this.canFly(this.ship().id) && module ? moduleDetail(module, this.statsOn(module)) : [];
    if ((changed ?? base).powerOverSubscribed) detail.unshift(el("span", "hangar-over", "Not enough power: some modules will shut down"));
    this.detailEl.replaceChildren(...detail);
  }

  /** What one module does on the ship on show. */
  private statsOn(module: ModuleConfig): ModuleStat[] {
    return statsOnShip(module, this.statsOf([module.id]));
  }

  // --- the panel -------------------------------------------------------------------------------

  private renderPanel(): void {
    const ship = this.ship();
    const owned = this.canFly(ship.id);
    const close = button("hangar-close", "✕", () => this.options.onClose());
    close.setAttribute("aria-label", "Back to the menu");
    this.tabsEl.replaceChildren(...TABS.map(([id, label]) => {
      const tab = button(`hangar-tab${owned && id === this.tab ? " active" : ""}`, label, () => this.openTab(id));
      tab.dataset["tab"] = id;
      tab.setAttribute("aria-pressed", String(owned && id === this.tab));
      tab.disabled = !owned;
      return tab;
    }), close);

    this.tiles = [];
    this.cards = [];
    const place = this.listEl?.scrollTop ?? 0;
    const key = `${ship.id} ${owned} ${this.tab} ${this.selected}`;
    this.listEl = el("div", "hangar-list");
    this.bodyEl.replaceChildren();
    if (this.error) this.bodyEl.append(el("div", "hangar-error", this.error));
    if (!owned) this.fillLockedBrief(this.listEl, ship);
    else if (this.tab === "modules") {
      this.bodyEl.append(this.slotTiles());
      this.fillModules(this.listEl, ship);
    } else if (this.tab === "paint") this.fillPaints(this.listEl, ship);
    else this.fillUpgrades(this.listEl, ship);
    this.bodyEl.append(this.listEl);
    if (key === this.listKey) this.listEl.scrollTop = place;
    this.listKey = key;
    this.sync();
  }

  private openTab(tab: Tab): void {
    if (tab === this.tab) return;
    this.tab = tab;
    this.before = fittedModuleIdsOf(this.slots);
    this.considered = null;
    this.lookAt(null);
    this.renderPanel();
  }

  /** Bring everything that shows the fit in line with it, without rebuilding what the pilot is touching. */
  private sync(): void {
    const ship = this.ship();
    this.slots.forEach((slot, index) => {
      const module = this.moduleNamed(slot.moduleId);
      const chosen = index === this.selected && this.tab === "modules";
      const tile = this.tiles[index];
      if (tile) {
        if (tile.dataset["module"] !== (slot.moduleId ?? "")) fillSlotTile(tile, ship, slot, module);
        tile.classList.toggle("open", chosen);
        tile.setAttribute("aria-pressed", String(chosen));
      }
      const mark = this.marks.get(index);
      if (!mark) return;
      mark.name.textContent = module ? (module.name ?? module.id) : "Empty";
      mark.width = mark.tag.offsetWidth;
      mark.root.classList.toggle("filled", !!module);
      mark.root.classList.toggle("open", chosen);
    });
    const slot = this.slots[this.selected];
    const drawOf = (id: string | null | undefined): number => this.moduleNamed(id)?.power?.draw ?? 0;
    const fit = this.statsOf(fittedModuleIdsOf(this.slots));
    const spare = fit.powerCapacity - fit.powerDrawTotal + drawOf(slot?.moduleId);
    for (const card of this.cards) {
      const id = card.dataset["module"];
      card.classList.toggle("fitted", id === slot?.moduleId);
      card.setAttribute("aria-pressed", String(id === slot?.moduleId));
      card.classList.toggle("considering", id === this.considered);
      // Said before the tap: this one asks for more than the ship has left.
      card.classList.toggle("heavy", drawOf(id) > spare);
    }
    const remove = this.listEl?.querySelector<HTMLButtonElement>(".hangar-remove");
    if (remove) remove.disabled = !slot?.moduleId;
    this.syncSpecs();
  }

  private slotTiles(): HTMLElement {
    const box = el("div", "hangar-slots");
    for (const kind of ["hardpoint", "internal"] as const) {
      const row = el("div", "hangar-slot-grid");
      row.dataset["kind"] = kind;
      this.slots.forEach((slot, index) => {
        if (slot.kind !== kind) return;
        const tile = button("hangar-slot", "", () => this.selectSlot(index));
        tile.dataset["kind"] = kind;
        tile.dataset["socket"] = slot.socketId;
        fillSlotTile(tile, this.ship(), slot, this.moduleNamed(slot.moduleId));
        this.tiles[index] = tile;
        row.append(tile);
      });
      row.style.setProperty("--count", String(row.childElementCount));
      row.classList.toggle("many", row.childElementCount > 2);
      box.append(row);
    }
    return box;
  }

  /** Everything the chosen slot can take: what the pilot has first, then what the shop still holds. */
  private fillModules(list: HTMLElement, ship: ShipConfig): void {
    const index = this.selected;
    const slot = this.slots[index];
    if (!slot) return;
    // A module stays usable where it is already fitted, whatever the licence says.
    const usable = (module: ModuleConfig): boolean =>
      this.ownership.ownedModules().has(module.id) || module.id === slot.moduleId;
    const { owned, locked } = moduleChoices(this.configs.getAll<ModuleConfig>("module"), slot.accepts, usable);

    const head = el("div", "hangar-list-head");
    head.append(
      el("span", "hangar-list-title", slotName(slot.socketId)),
      button("hangar-link hangar-remove", "Remove", () => this.equip(index, null)),
    );
    const grid = el("div", "hangar-card-grid");
    for (const module of owned) {
      const card = moduleCard(ship, module, this.statsOn(module), null, () => this.equip(index, module.id));
      // A mouse can ask before it acts. A finger acts, and the change is as easy to take back.
      card.addEventListener("pointerenter", (ev) => { if (ev.pointerType !== "touch") this.consider(module.id); });
      card.addEventListener("pointerleave", () => this.consider(null));
      card.addEventListener("focus", () => { if (card.matches(":focus-visible")) this.consider(module.id); });
      card.addEventListener("blur", () => this.consider(null));
      this.cards.push(card);
      grid.append(card);
    }
    list.append(head, grid);
    if (locked.length === 0) return;
    const shopHead = el("div", "hangar-list-head");
    shopHead.append(el("span", "hangar-list-title", "In the shop"), button("hangar-link", "Open the shop ›", () => this.options.onShop()));
    const shop = el("div", "hangar-card-grid");
    for (const module of locked) {
      shop.append(moduleCard(ship, module, this.statsOn(module), this.lockOf(module), () => this.options.onShop(module.name)));
    }
    list.append(shopHead, shop);
  }

  private consider(moduleId: string | null): void {
    const wanted = moduleId === this.slots[this.selected]?.moduleId ? null : moduleId;
    if (wanted === this.considered) return;
    this.considered = wanted;
    this.sync();
  }

  /** What stands between the pilot and a module: their level if it is too low, else its price. */
  private lockOf(module: ModuleConfig): string {
    const state = this.auth.getState();
    const needs = module.requiresLevel ?? 0;
    return state.status === "authed" && needs > state.profile.level ? `LEVEL ${needs}` : priceLabel(module.price);
  }

  private fillPaints(list: HTMLElement, ship: ShipConfig): void {
    const grid = el("div", "hangar-card-grid");
    for (const skin of hangarSkinEntries(this.configs, this.ownership, ship.id)) {
      const wear = (): Promise<void> => buyAndEquipSkin(this.ownership, ship.id, skin.id, skin.owned);
      grid.append(skinCard(skin, () => void this.account(wear, "Could not buy or equip that paint")));
    }
    list.append(grid);
  }

  private fillUpgrades(list: HTMLElement, ship: ShipConfig): void {
    const state = this.auth.getState();
    const credits = state.status === "authed" ? state.profile.credits : null;
    list.append(el("div", "hangar-hint", credits === null
      ? "Upgrades are bought with the credits you win online. Sign in from the menu to start earning them."
      : `You have ${credits} credits.`));
    const levels = this.upgrades();
    for (const track of Object.keys(UPGRADE_LABELS) as UpgradeTrackName[]) {
      const config = this.configs.get<UpgradeConfig>("upgrade", ship.upgradeTracks[track]);
      const buy = async (): Promise<void> => {
        await this.api.upgradeShip(ship.id, track);
        await this.auth.refreshProfile();
        this.apiShips = (await this.api.ships()).ships;
        this.persistSelection();
      };
      list.append(upgradeRow(UPGRADE_LABELS[track], config, levels[track],
        (price) => credits !== null && credits >= price, () => void this.account(buy, "Upgrade failed")));
    }
  }

  /** What a ship you have not bought says about itself. */
  private fillLockedBrief(list: HTMLElement, ship: ShipConfig): void {
    const mounts = this.slots.filter((slot) => slot.kind === "hardpoint").length;
    list.append(
      el("div", "hangar-list-title", `${ship.name ?? ship.id}, ${ship.class} ship`),
      el("div", "hangar-locked-stats", `${mounts} mounts on the hull · ${this.slots.length - mounts} systems inside`),
      el("div", "hangar-hint", "Not yours yet. Buy it to fit it and fly it: it comes ready to go."),
      button("hangar-btn primary hangar-buy", `Buy · ${priceLabel(shipPrice(ship))}`, () =>
        void this.account(() => this.ownership.buyShip(ship.id), "Purchase failed")),
    );
  }
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}
