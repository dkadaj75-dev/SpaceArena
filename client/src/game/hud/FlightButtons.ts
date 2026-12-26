import {
  abilityOf,
  tankReady,
  type ConfigService,
  type ModuleConfig,
  type ModuleFamily,
  type ModuleSnapshot,
  type ModuleState,
  type ShipSnapshot,
  type ThemeConfig,
} from "@space-arena/shared";
import type { SpeedControlKind } from "../../core/userSettings.js";
import type { GameSession } from "../GameSession.js";
import { DEFAULT_DESIGN_TOKENS } from "../themeTokens.js";
import type { FlightHudLayout } from "./flightHudLayout.js";
import { keyLetter } from "./flightInput.js";
import type { InputMode } from "./inputMode.js";
import { moduleIconId } from "./moduleIcons.js";
import { RoundButton, type RingKind } from "./RoundButton.js";
import { SpeedControl } from "./SpeedControl.js";
import type { SpeedWay, Throttle } from "./Throttle.js";

const THEME_ID = "theme.default";

export const MODULE_FAMILY_COLOR_FALLBACKS: Readonly<Record<ModuleFamily, string>> = {
  shield: DEFAULT_DESIGN_TOKENS.blue500,
  missile: DEFAULT_DESIGN_TOKENS.red500,
  laser: DEFAULT_DESIGN_TOKENS.red500,
  kinetic: DEFAULT_DESIGN_TOKENS.red500,
  utility: DEFAULT_DESIGN_TOKENS.white,
  // The two support families read as NOT-a-gun at a glance: the slowing ray borrows
  // the blue of the other things that act on a hull without damaging it, the repair
  // field takes green, the one hue nothing else here uses.
  disruptor: DEFAULT_DESIGN_TOKENS.blue500,
  repair: DEFAULT_DESIGN_TOKENS.green500,
  boost: DEFAULT_DESIGN_TOKENS.blue500,
  engine: DEFAULT_DESIGN_TOKENS.blue500,
  generator: DEFAULT_DESIGN_TOKENS.blue500,
  hull: DEFAULT_DESIGN_TOKENS.white,
  countermeasure: DEFAULT_DESIGN_TOKENS.blue500,
  sensors: DEFAULT_DESIGN_TOKENS.white,
};

export function resolveModuleFamilyColor(theme: ThemeConfig | undefined, family: ModuleFamily): string {
  return theme?.hud?.modules?.familyColors?.[family] ?? MODULE_FAMILY_COLOR_FALLBACKS[family];
}

/** Longest word a button will print. */
const CAPTION_MAX_CHARS = 7;

/**
 * The word printed in a module's button — SHIELD, SLOW, MISSILE. The first word of its
 * short name, or its family when that word is too long to print whole: a cut-off
 * "DEFLECT" says less than "SHIELD" does.
 */
export function moduleCaption(cfg: Pick<ModuleConfig, "id" | "name" | "family" | "ui">): string {
  const first = (cfg.ui?.shortName ?? cfg.name ?? cfg.id).trim().split(/\s+/)[0]!;
  return (first.length > CAPTION_MAX_CHARS ? cfg.family : first).toUpperCase().slice(0, CAPTION_MAX_CHARS);
}

/** A weapon that shoots where the nose points: it fires with or without a lock. */
export function isGun(cfg: Pick<ModuleConfig, "fire"> | undefined): boolean {
  return cfg?.fire !== undefined && cfg.fire.projectile?.turnRate === undefined;
}

/** A weapon that chases its target, and needs a lock to have one. */
export function isSeeker(cfg: Pick<ModuleConfig, "fire"> | undefined): boolean {
  return cfg?.fire?.projectile?.turnRate !== undefined;
}

/** A module the pilot switches on: a shield or an ability. Plating, engines, reactors… just work. */
function isSwitched(cfg: ModuleConfig): boolean {
  return cfg.mitigation !== undefined || abilityOf(cfg) !== undefined;
}

/**
 * "Low" is a quarter of the magazine, floor 1 round: on a 24-round autocannon
 * that is the last 6, and on a 4-round rack it is the last one. A fixed count
 * would either scream on the cannon or never fire on the rack.
 */
export function lowAmmoThreshold(clipSize: number): number {
  return Math.max(1, Math.ceil(clipSize * 0.25));
}

/** Seconds left: whole ones while there is more than one, tenths in the last. */
export function formatRemainingSec(seconds: number): string {
  return seconds >= 1 ? String(Math.ceil(seconds)) : seconds.toFixed(1);
}

/** How fast this ship fills its tanks, against what its modules say of themselves. */
export interface Refill {
  shields: number;
  others: number;
}

/** The wait for a tank that ran too low to be switched on again, or null while it can be. */
function tankWait(module: ModuleSnapshot, cfg: ModuleConfig, refill: Refill): { left: number; total: number } | null {
  if (!cfg.energy || module.state === "active" || module.state === "deploying" || tankReady(module, cfg)) return null;
  const perSec = cfg.energy.rechargePerSec * (cfg.mitigation ? refill.shields : refill.others);
  if (!(perSec > 0)) return null;
  const needed = module.energyCapacity * cfg.energy.rearmAbove;
  return { left: (needed - module.energy) / perSec, total: needed / perSec };
}

/** What the rest of the flight controls decided this frame, for the buttons to show. */
export interface PilotActions {
  /** Hardpoint bits of the weapons firing, whatever set them off. */
  firing: number;
  boosting: boolean;
  /** The rules refuse the afterburner: this ship carries a flag. */
  boostBlocked: boolean;
  refill: Refill;
  /** SLOWER or FASTER is being held. */
  speed: SpeedWay;
}

interface ModuleButton {
  hardpointIndex: number;
  button: RoundButton;
}

const STATES: readonly ModuleState[] = ["retracted", "deploying", "active", "retracting", "reloading"];

/**
 * Everything the right thumb does, in one place in the corner:
 *
 *  - **FIRE** — every gun at once. Guns shoot where the nose points, so there is
 *    never a reason to pick one: they share the biggest button.
 *  - **SLOWER** and **FASTER**, or a slider in their place — see {@link SpeedControl}.
 *  - **BOOST** — held like a pedal.
 *  - one button per **missile rack** (held), **shield** and **ability** (tapped);
 *  - **DECOY** — throws the countermeasure pod.
 *
 * With a mouse nobody presses these; they are the legend and the dials, and each
 * prints the key that does its job. They then sit on the side of the hand that does it:
 * the speed at the bottom left, the weapons and the rest at the bottom right.
 *
 * Modules are keyed by `hardpointIndex` throughout, never array position: a snapshot
 * leaves empty hardpoints out.
 */
export class FlightButtons {
  /** Hardpoint bits of the fitted guns, and of the weapons that need a lock. */
  guns = 0;
  seekers = 0;

  private readonly container: HTMLDivElement;
  /** Everything is placed from one of the two bottom corners. */
  private readonly left = pivot("hud-buttons left");
  private readonly right = pivot("hud-buttons");
  private readonly boost: RoundButton;
  private readonly speed: SpeedControl;
  private fire: RoundButton | null = null;
  private decoy: RoundButton | null = null;
  private modules: ModuleButton[] = [];
  /** Hardpoint → module id of the fitting the buttons were built for. */
  private readonly fitting = new Map<number, string>();
  private enabled = false;
  private mode: InputMode = "mouse";

  constructor(
    root: HTMLElement,
    private readonly configs: ConfigService,
    private readonly session: GameSession,
    private layout: FlightHudLayout,
    throttle: Throttle,
    /** FIRE went down. */
    private readonly onFire: () => void,
  ) {
    this.container = document.createElement("div");
    this.container.className = "hud-modules";
    this.container.append(this.left, this.right);
    root.appendChild(this.container);
    this.speed = new SpeedControl(throttle, (options) => this.add(options));
    this.boost = this.add({ id: "boost", name: "Boost", caption: "BOOST", icon: "boost", className: "hud-boost-btn" });
    this.setEnabled(false);
    // A button let go of outside itself, or a window that lost the player, must never
    // leave a gun firing.
    document.addEventListener("pointerup", this.onRelease);
    document.addEventListener("pointercancel", this.onRelease);
    window.addEventListener("blur", this.releaseAll);
  }

  get fireHeld(): boolean {
    return this.fire?.held === true;
  }

  /** Hardpoint bits of the missile racks whose button is down. */
  get racksHeld(): number {
    let mask = 0;
    for (const { hardpointIndex, button } of this.modules) if (button.held) mask |= 1 << hardpointIndex;
    return mask;
  }

  get boostHeld(): boolean {
    return this.boost.held;
  }

  get speedHeld(): SpeedWay {
    return this.speed.held;
  }

  setSpeedControl(kind: SpeedControlKind): void {
    this.speed.setKind(kind);
  }

  /** Off for a dead pilot and on the results screen. Lets go of everything: nobody respawns shooting. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.container.classList.toggle("disabled", !enabled);
    if (!enabled) this.releaseAll();
  }

  applyLayout(layout: FlightHudLayout, mode: InputMode): void {
    this.layout = layout;
    this.mode = mode;
    this.place();
  }

  /** The number row: 1 is the first button that is tapped rather than held. */
  tap(oneBased: number): void {
    const tapped = this.modules.filter((m) => !(this.seekers & (1 << m.hardpointIndex)));
    const entry = tapped[oneBased - 1];
    if (entry) this.toggle(entry.hardpointIndex);
    else if (this.decoy && oneBased === tapped.length + 1) this.throwDecoy();
  }

  update(ship: ShipSnapshot, actions: PilotActions): void {
    if (!this.matches(ship.modules)) this.rebuild(ship.modules);
    this.showGuns(ship, actions);
    for (const { hardpointIndex, button } of this.modules) {
      const module = ship.modules.find((m) => m.hardpointIndex === hardpointIndex);
      if (module) this.showModule(button, module, ship, (actions.firing & (1 << hardpointIndex)) !== 0, actions.refill);
    }
    this.speed.update(actions.speed);
    for (const module of ship.modules) {
      const cfg = this.configs.get<ModuleConfig>("module", module.moduleId);
      if (cfg?.boost) {
        this.boost.flag("active", actions.boosting);
        this.boost.flag("disabled", actions.boostBlocked);
        const wait = tankWait(module, cfg, actions.refill);
        if (wait) this.boost.setRing("cooldown", percent(wait.total - wait.left, wait.total));
        else this.boost.setRing(module.energyCapacity > 0 ? "energy" : null, percent(module.energy, module.energyCapacity));
        this.boost.setText("count", wait ? formatRemainingSec(wait.left) : "");
      }
      if (cfg?.jettison) {
        const cooling = module.cycleTimer > 0;
        this.decoy?.flag("disabled", cooling);
        this.decoy?.setRing(
          cooling ? "cooldown" : null,
          percent(cfg.jettison.cooldownSec - module.cycleTimer, cfg.jettison.cooldownSec),
        );
        this.decoy?.setText("count", cooling ? formatRemainingSec(module.cycleTimer) : "");
      }
    }
  }

  /** FIRE speaks for all the guns, so it only looks out of action when every one of them is. */
  private showGuns(ship: ShipSnapshot, { firing }: PilotActions): void {
    if (!this.fire) return;
    let rounds = 0;
    let clip = 0;
    let powered = false;
    let ready = false;
    let reload: { left: number; total: number } | null = null;
    for (const module of ship.modules) {
      if (!(this.guns & (1 << module.hardpointIndex))) continue;
      const magazine = this.configs.get<ModuleConfig>("module", module.moduleId)?.fire?.clip;
      const loaded = module.rounds ?? 0;
      if (module.state !== "retracted") powered = true;
      if (module.state === "active" && (!magazine || loaded > 0)) ready = true;
      if (!magazine) continue;
      clip += magazine.size;
      rounds += loaded;
      const left = magazine.reloadSec - module.stateTimer;
      if (module.state === "reloading" && (!reload || left < reload.left)) reload = { left, total: magazine.reloadSec };
    }
    this.fire.flag("firing", (firing & this.guns) !== 0);
    this.fire.flag("unpowered", !powered);
    this.fire.flag("state-active", ready);
    this.fire.flag("state-reloading", powered && !ready);
    // An empty cannon beside a laser that still fires: the ring tells when it is back.
    showAmmo(this.fire, rounds, ready && rounds === 0 ? 0 : clip);
    this.fire.setRing(reload && "reload", reload ? percent(reload.total - reload.left, reload.total) : 0);
    this.fire.setText("count", reload && !ready ? formatRemainingSec(Math.max(0, reload.left)) : "");
  }

  private showModule(button: RoundButton, module: ModuleSnapshot, ship: ShipSnapshot, firing: boolean, refill: Refill): void {
    const cfg = this.configs.get<ModuleConfig>("module", module.moduleId);
    const clip = cfg?.fire?.clip;
    let ring: RingKind | null = null;
    let left = 0;
    let total = 0;
    if (module.state === "reloading" && clip) {
      [ring, left, total] = ["reload", Math.max(0, clip.reloadSec - module.stateTimer), clip.reloadSec];
    } else if (module.cycleTimer > 0 && cfg) {
      // Between two missiles, between two pulses, or a shield that was shot down and
      // may not come up yet. While that runs it is the only thing worth knowing.
      const wait = cfg.mitigation?.collapseCooldownSec ?? abilityOf(cfg)?.cooldownSec ?? cfg.fire?.cycleTime ?? 0;
      [ring, left, total] = ["cooldown", module.cycleTimer, wait];
    } else if (module.energyCapacity > 0) {
      ring = "energy";
    }
    const tank = cfg && ring !== "reload" ? tankWait(module, cfg, refill) : null;
    if (tank && tank.left > left) [ring, left, total] = ["cooldown", tank.left, tank.total];
    const energy = percent(module.energy, module.energyCapacity);
    // Both rings mean "ready when full".
    button.setRing(ring, ring === "energy" ? energy : percent(total - left, total));
    button.setText("count", left > 0 ? formatRemainingSec(left) : "");
    button.flag("ring-danger", ring === "energy" && energy <= 15);
    button.flag("no-energy", ring === "energy" && module.energy <= 0);
    for (const state of STATES) button.flag(`state-${state}`, module.state === state);
    showAmmo(button, module.rounds ?? 0, clip?.size ?? 0);

    const seeker = isSeeker(cfg);
    button.flag("firing", firing);
    // Only on a server from before every gun was fed: one that had no power at launch stays cold.
    button.flag("unpowered", seeker && module.state === "retracted");
    button.flag("unarmable", seeker && module.state === "active" && !ship.locked);
  }

  private matches(modules: readonly ModuleSnapshot[]): boolean {
    if (modules.length !== this.fitting.size) return false;
    for (const m of modules) if (this.fitting.get(m.hardpointIndex) !== m.moduleId) return false;
    return true;
  }

  private rebuild(modules: readonly ModuleSnapshot[]): void {
    this.fitting.clear();
    this.guns = this.seekers = 0;
    this.fire?.remove();
    this.decoy?.remove();
    this.fire = this.decoy = null;
    for (const { button } of this.modules) button.remove();
    this.modules = [];
    let boosts = false;

    // Missiles first: they are weapons, so they sit next to FIRE.
    const ordered = [...modules].sort((a, b) => a.hardpointIndex - b.hardpointIndex);
    const later: Array<() => void> = [];
    for (const { hardpointIndex, moduleId } of ordered) {
      this.fitting.set(hardpointIndex, moduleId);
      const cfg = this.configs.get<ModuleConfig>("module", moduleId);
      if (!cfg) continue;
      if (cfg.boost) boosts = true;
      if (cfg.jettison) {
        this.decoy = this.add(
          { id: "jettison", name: "Throw a decoy", caption: "DECOY", icon: "countermeasure", onTap: () => this.throwDecoy() },
          "countermeasure",
        );
      }
      if (isGun(cfg)) {
        this.guns |= 1 << hardpointIndex;
        this.fire ??= this.add(
          { id: "fire", name: "Fire", caption: "FIRE", icon: moduleIconId(cfg), onPress: this.onFire },
          cfg.family,
        );
        continue;
      }
      const seeker = isSeeker(cfg);
      if (!seeker && !isSwitched(cfg)) continue;
      if (seeker) this.seekers |= 1 << hardpointIndex;
      const build = (): void => {
        const button = this.add(
          {
            id: "module",
            name: cfg.name ?? moduleId,
            caption: moduleCaption(cfg),
            icon: moduleIconId(cfg),
            className: `family-${cfg.family}`,
            ...(!seeker && { onTap: () => this.toggle(hardpointIndex) }),
          },
          cfg.family,
        );
        button.el.dataset["hardpoint"] = String(hardpointIndex);
        this.modules.push({ hardpointIndex, button });
      };
      if (seeker) build();
      else later.push(build);
    }
    for (const build of later) build();
    this.boost.el.hidden = !boosts;
    this.place();
  }

  private add(options: ConstructorParameters<typeof RoundButton>[1], family: ModuleFamily = "boost"): RoundButton {
    const button = new RoundButton(this.right, options);
    button.el.dataset["family"] = family;
    this.tint(button);
    return button;
  }

  private tint(button: RoundButton): void {
    const family = button.el.dataset["family"] as ModuleFamily;
    button.el.style.setProperty(
      "--hud-module-family-color",
      resolveModuleFamilyColor(this.configs.get<ThemeConfig>("theme", THEME_ID), family),
    );
  }

  private place(): void {
    const { buttons } = this.layout;
    const all = [this.boost, this.fire, this.decoy, ...this.modules.map((m) => m.button)];
    for (const button of all) if (button) this.tint(button);

    if (this.mode === "touch") {
      this.right.append(this.boost.el);
      this.fire?.place(buttons.fire);
      this.boost.place(buttons.boost);
      this.speed.place(this.right, buttons.speed, null);
      // More modules than places: the last one is shared, which no shipped hull does.
      this.modules.forEach((m, i) => m.button.place(buttons.modules[Math.min(i, buttons.modules.length - 1)]!));
      // The decoy moves up into the first place they leave free.
      this.decoy?.place(buttons.modules[this.modules.length] ?? buttons.jettison);
      for (const button of all) button?.setText("key", "");
      return;
    }
    const { sizePx, gapPx, yPx } = buttons.row;
    // Under the left hand: how fast she goes. Measured from the left, so counted backwards.
    const { widthPx } = buttons.speed;
    this.speed.place(this.left, { xPx: -widthPx / 2, yPx, widthPx, heightPx: sizePx }, [
      keyLetter("KeyS"),
      "WHEEL",
      keyLetter("KeyW"),
    ]);
    this.left.append(this.boost.el);
    this.boost.place({ xPx: -(widthPx + gapPx + sizePx / 2), yPx, sizePx });
    this.boost.setText("key", "SHIFT");

    // Under the right one, read from the left: what shoots, what helps.
    const row: Array<[RoundButton, string]> = [];
    if (this.fire) row.push([this.fire, "CLICK"]);
    let number = 1;
    for (const { hardpointIndex, button } of this.modules) {
      row.push([button, this.seekers & (1 << hardpointIndex) ? "R-CLICK" : String(number++)]);
    }
    if (this.decoy) row.push([this.decoy, String(number)]);
    row.reverse().forEach(([button, key], i) => {
      button.place({ xPx: sizePx / 2 + i * (sizePx + gapPx), yPx, sizePx });
      button.setText("key", key);
    });
  }

  private toggle(hardpointIndex: number): void {
    // A dead pilot on the respawn wait has no shield to raise.
    if (this.enabled) this.session.order({ kind: "moduleToggle", hardpointIndex });
  }

  private throwDecoy(): void {
    if (this.enabled) this.session.order({ kind: "jettisonCountermeasure" });
  }

  private readonly onRelease = (ev: PointerEvent): void => this.releaseAll(ev.pointerId);

  private readonly releaseAll = (by: number | Event | null = null): void => {
    const pointerId = typeof by === "number" ? by : null;
    this.fire?.release(pointerId);
    this.boost.release(pointerId);
    this.speed.release(pointerId);
    for (const { button } of this.modules) button.release(pointerId);
  };

  dispose(): void {
    document.removeEventListener("pointerup", this.onRelease);
    document.removeEventListener("pointercancel", this.onRelease);
    window.removeEventListener("blur", this.releaseAll);
    this.container.remove();
  }
}

function pivot(className: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

/** Only a magazine-fed weapon has any of this; a laser gets no counter rather than an invented one. */
function showAmmo(button: RoundButton, rounds: number, clip: number): void {
  button.setText("rounds", clip === 0 ? "" : rounds > 0 ? String(rounds) : "DRY");
  button.flag("dry", clip > 0 && rounds <= 0);
  button.flag("low-ammo", rounds > 0 && rounds <= lowAmmoThreshold(clip));
}

function percent(value: number, of: number): number {
  return of > 0 ? (100 * value) / of : 0;
}
