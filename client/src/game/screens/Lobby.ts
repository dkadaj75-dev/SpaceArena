import { appVersion } from "../../core/appVersion.js";
import {
  campaignOf,
  createLogger,
  type ConfigEvents,
  type ConfigService,
  type EventBus,
  type GamemodeConfig,
  type ThemeConfig,
  type TutorialConfig,
} from "@space-arena/shared";
import type { AuthService, AuthState } from "../../core/AuthService.js";
import {
  SERVER_OFFLINE_HINT,
  SERVER_OFFLINE_MESSAGE,
  type ServerHealthState,
} from "../../core/serverHealth.js";
import { applyMenuTheme, createMenuBackdrop, injectScreenStyle } from "./screenStyle.js";
import { iconElement } from "./menuIcons.js";
import { menuGroups } from "./menuModes.js";
import type { MenuTheme } from "./menuTheme.js";
import { missionCompleted } from "../tutorial/tutorialProgress.js";

const log = createLogger("Lobby");

const THEME_ID = "theme.default";
export const OFFLINE_HEALTH_REFRESH_MS = 10_000;

export type LobbyChoice =
  /** Offline and unrewarded: flight school, or the mission `id` names. */
  | { kind: "tutorial"; id?: string }
  | { kind: "online"; gamemode: string };

interface TrackedButton {
  el: HTMLButtonElement;
  /** Server-backed when reachable; locally bot-backed when it is not. */
  online: boolean;
}

export interface LobbyCallbacks {
  onChoose: (choice: LobbyChoice) => void;
  onLogout: () => void;
  onAccountRequested: (tab: "login" | "register") => void;
  onHangarRequested: () => void;
  /** SHOP — hulls, modules and paints; a Fleet destination like the Hangar. */
  onShopRequested: () => void;
  /** Gear button — opens the 5.8 settings screen over the lobby. */
  onSettingsRequested: () => void;
  /**
   * Called whenever the menu appears or disappears, so the caller can raise and
   * drop the 3D diorama behind it. The lobby is shown from a dozen call sites,
   * which is exactly why the backdrop is driven from here rather than from each
   * of them.
   */
  onVisibilityChange?: (visible: boolean) => void;
}

/** What the menu shows: the one question it opens with, or what lies behind either answer. */
export type LobbyPage = "root" | "solo" | "multiplayer";

/**
 * Why a page full of mode cards refuses to open a match.
 *
 * "Skip (offline practice)" against a REACHABLE server leaves you unauthed, so
 * every mode card comes back disabled — and the only explanation used to be a
 * `title` tooltip, which a phone cannot show at all (finding 12). This line
 * says it in the open, and names the two places that ARE playable without an
 * account, since the link that got you here promised offline practice.
 */
const ONLINE_LOCKED_NOTE =
  "Log in to play online. Everything under Solo works without an account.";

/**
 * Main menu (ROADMAP §7 2.8 client, restyled by §10 5.8).
 *
 * It opens on a single question, Solo or Multiplayer (owner 2026-12-26: the
 * first screen must not overwhelm), and nothing else competes with it. Each
 * answer is one page of things to start, never a menu of menus.
 *
 * Structure is deliberately data-first: the layout is fixed but the mode cards
 * are generated from the gamemode configs and the missions from the tutorial
 * configs, so a content pack that adds one gets an entry with no code change. The
 * look — nebula backdrop, cyan/orange accents, title treatment — comes from
 * `theme.menu` through {@link applyMenuTheme}, and hot-reloads with the theme.
 *
 * When the server is reachable, mode entries require an identity and join an
 * authoritative room. When it is absent (including GitHub Pages), the same
 * entries stay enabled and launch the local simulation with bot-filled teams.
 */
export class Lobby {
  private readonly root: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly subtitleEl: HTMLDivElement;
  private readonly sections: HTMLDivElement;
  private readonly buttons: TrackedButton[] = [];
  private readonly unsubscribeAuth: () => void;
  private readonly unsubscribeHealth: () => void;
  private readonly unsubscribeTheme: (() => void) | null = null;
  private readonly callbacks: LobbyCallbacks;
  /** Persistent "the game server did not answer" banner on the Online section. */
  private readonly offlineBadge: HTMLDivElement;
  private readonly offlineDetail: HTMLSpanElement;
  private readonly onlineCount: HTMLDivElement;
  private healthRefreshTimer: ReturnType<typeof setInterval> | null = null;
  /** Every page, built once and hidden: `setBusy` and the online gate walk one fixed list of buttons. */
  private readonly pages: Record<LobbyPage, HTMLDivElement> = { root: page("root"), solo: page("solo"), multiplayer: page("multiplayer") };
  /** "Log in to play online", under the modes it explains. */
  private readonly lockedNote: HTMLDivElement;
  private readonly missions: { id: string; card: HTMLButtonElement; badge: HTMLElement; note: HTMLElement }[] = [];
  private current: LobbyPage = "root";
  /**
   * The server's last player count. Held because the line it feeds is gated on
   * BEING able to play online, which changes on auth events the health probe
   * knows nothing about.
   */
  private playersOnline: number | undefined;

  constructor(
    parent: HTMLElement,
    private readonly configs: ConfigService,
    private readonly auth: AuthService,
    private readonly serverHealth: ServerHealthState,
    callbacks: LobbyCallbacks,
    bus?: EventBus<ConfigEvents>,
  ) {
    this.callbacks = callbacks;
    injectScreenStyle();
    this.root = document.createElement("div");
    this.root.className = "lobby-overlay game-screen sa-screen sa-menu";
    this.root.style.zIndex = "20";
    // The CSS nebula is the FALLBACK backdrop. When the pack stages a 3D scene
    // it renders behind this overlay instead, so the flat backdrop would simply
    // hide it — `.sa-menu-bg` is opaque and covers the whole screen.
    //
    // Which is why "the pack says no scene" and "there is no pack" must not be
    // the same branch. Boot continues past a content-pack failure (main.ts), so
    // a failed fetch used to land here as `?? "none"` and hang an opaque sheet
    // over a diorama that was rendering fine underneath. On a missing pack we
    // now say so loudly and leave the 3D window UNCOVERED: an unstyled menu
    // over a live scene is a far better failure than a black rectangle that
    // looks deliberate and reports nothing.
    const theme = this.configs.get<ThemeConfig>("theme", THEME_ID);
    const sceneKind = theme?.menu?.scene?.kind;
    if (!theme?.menu) {
      log.error(
        "theme pack missing or failed to load — menu backdrop suppressed so the 3D window stays visible",
        { themeId: THEME_ID, haveTheme: theme !== undefined && theme !== null },
      );
      this.root.dataset["diorama"] = "unknown";
    } else if ((sceneKind ?? "none") === "none") {
      this.root.append(createMenuBackdrop());
    } else {
      this.root.dataset["diorama"] = "on";
    }

    this.header = document.createElement("div");
    this.header.className = "sa-screen-header";
    this.root.append(this.header);

    const titleWrap = document.createElement("div");
    titleWrap.className = "sa-menu-titlewrap";
    this.titleEl = document.createElement("h1");
    this.titleEl.className = "sa-screen-title";
    this.subtitleEl = document.createElement("div");
    this.subtitleEl.className = "sa-menu-subtitle";
    const rule = document.createElement("div");
    rule.className = "sa-menu-rule";
    // Deliberately discreet (owner 2026-08-23): a small muted line under the
    // title rule, present only while the server is reachable and counting.
    this.onlineCount = document.createElement("div");
    this.onlineCount.className = "sa-menu-online-count";
    titleWrap.append(this.titleEl, this.subtitleEl, rule, this.onlineCount);
    this.root.append(titleWrap);

    // Built before buildSections() so the Multiplayer page can adopt it as its
    // first child; hidden until someone reports the server missing.
    this.offlineBadge = document.createElement("div");
    this.offlineBadge.className = "sa-menu-offline-badge";
    this.offlineBadge.dataset["serverOffline"] = "";
    this.offlineBadge.setAttribute("role", "status");
    this.offlineDetail = span("detail", "");
    this.offlineBadge.append(dot(), span("text", SERVER_OFFLINE_MESSAGE), this.offlineDetail);

    this.sections = document.createElement("div");
    this.sections.className = "sa-menu-sections";
    this.root.append(this.sections);
    this.lockedNote = document.createElement("div");
    this.lockedNote.className = "sa-menu-locked-note";
    this.lockedNote.dataset["lobbyLocked"] = "";
    this.lockedNote.textContent = ONLINE_LOCKED_NOTE;
    this.lockedNote.hidden = true;
    this.buildSections();

    this.status = document.createElement("div");
    this.status.className = "sa-screen-status";
    this.root.append(this.status);

    const version = span("sa-menu-version", appVersion());
    this.root.append(version);

    parent.append(this.root);

    this.applyTheme();
    if (bus) {
      this.unsubscribeTheme = bus.on("config:changed", (evt) => {
        if (evt.type === "theme") this.applyTheme();
      });
    }

    this.unsubscribeAuth = this.auth.onChange((state) => this.renderHeader(state));
    this.unsubscribeHealth = this.serverHealth.subscribe((health) =>
      this.renderServerHealth(health.online, health.detail, health.playersOnline),
    );
    this.renderHeader(this.auth.getState());
  }

  /** Push `theme.menu` at the screen (initial paint + every theme hot-reload). */
  private applyTheme(): void {
    const menu: MenuTheme = applyMenuTheme(this.root, this.configs.get<ThemeConfig>("theme", THEME_ID));
    this.titleEl.textContent = menu.titleText;
    this.subtitleEl.textContent = menu.titleSubtitle;
  }

  private buildSections(): void {
    this.sections.append(this.pages.root, this.pages.solo, this.pages.multiplayer);
    const solo = this.buildSolo();
    const multiplayer = this.buildMultiplayer();

    const gates = document.createElement("div");
    gates.className = "sa-menu-play";
    if (solo) gates.append(this.button("Solo", solo, "solo", () => this.open("solo"), "sa-menu-gate"));
    if (multiplayer) gates.append(this.button("Multiplayer", multiplayer, "multiplayer", () => this.open("multiplayer"), "sa-menu-gate"));

    // Places to go, not things to start: smaller, and below the question.
    const destinations = document.createElement("div");
    destinations.className = "sa-menu-destinations";
    destinations.append(
      this.button("Hangar", "", "hangar", () => this.callbacks.onHangarRequested()),
      // Offline-capable like the Hangar: the ledger is local without an account,
      // so a pilot with no login can still buy (contract §3).
      this.button("Shop", "", "shop", () => this.callbacks.onShopRequested()),
    );
    this.pages.root.append(gates, destinations);
    this.open("root");
  }

  /** The campaign in the order it is authored, then flight school. Returns what its button promises; empty ⇒ no page. */
  private buildSolo(): string {
    const tutorials = this.configs.getAll<TutorialConfig>("tutorial");
    const campaign = campaignOf(tutorials);
    // The tutorial is a content config, so a pack without it has no button.
    const school = tutorials.some((each) => !each.menu);
    if (campaign.length === 0 && !school) return "";
    const cards = document.createElement("div");
    cards.className = "sa-menu-cards";
    campaign.forEach(({ id, menu }, i) => {
      const card = this.button(menu!.label, menu!.blurb, "solo", () => this.choose({ kind: "tutorial", id }), "sa-menu-mission");
      card.dataset["mission"] = id;
      const badge = span("sa-menu-mission-badge", String(i + 1));
      card.querySelector(".sa-menu-icon")!.replaceWith(badge);
      const note = span("sa-menu-mission-note", "");
      card.querySelector(".sa-menu-card-text")!.append(note);
      this.missions.push({ id, card, badge, note });
      cards.append(card);
    });
    if (school) cards.append(this.button("Tutorial", "Learn to fly", "tutorial", () => this.choose({ kind: "tutorial" })));
    this.pages.solo.append(heading(campaign.length ? "Campaign" : "Solo"), cards, this.backButton());
    return campaign.length ? "Play the story" : "Learn to fly";
  }

  /** Which missions are behind the player, and which one is next. Read every time the menu appears. */
  private renderMissions(): void {
    const next = this.missions.find(({ id }) => !missionCompleted(id));
    this.missions.forEach((mission, i) => {
      const done = missionCompleted(mission.id);
      mission.badge.textContent = done ? "✓" : String(i + 1);
      mission.note.textContent = done ? "Completed" : mission === next ? "Next mission" : "";
      mission.card.classList.toggle("done", done);
      mission.card.classList.toggle("next", mission === next);
    });
  }

  /**
   * Every mode at once, under the heading its config authored
   * (`gamemode.menu.group`): with one of them per heading or two, opening each
   * group separately was a menu inside a menu.
   */
  private buildMultiplayer(): string {
    const groups = menuGroups(this.configs.getAll<GamemodeConfig>("gamemode"));
    if (groups.length === 0) return "";
    const grid = document.createElement("div");
    grid.className = "sa-menu-play";
    for (const group of groups) {
      const box = document.createElement("div");
      box.className = "sa-menu-group";
      box.dataset["group"] = group.title.toLowerCase();
      const cards = document.createElement("div");
      cards.className = "sa-menu-cards";
      for (const mode of group.modes) {
        cards.append(this.modeCard(mode.id, mode.label, mode.blurb, mode.icon, mode.teams));
      }
      box.append(heading(group.title), cards);
      grid.append(box);
    }
    this.pages.multiplayer.append(this.offlineBadge, grid, this.lockedNote, this.backButton());
    return groups.map((group) => group.title).join(", ");
  }

  private backButton(): HTMLButtonElement {
    return this.button("Back", "", "back", () => this.open("root"), "sa-menu-back");
  }

  /** Swap what the menu shows. The header stays: the account chip and the gear are about the player, not a page. */
  private open(to: LobbyPage): void {
    this.current = to;
    for (const [name, el] of Object.entries(this.pages)) el.hidden = name !== to;
    this.sections.dataset["view"] = to;
    this.renderMissions();
  }

  /** Which page is showing. Exposed for tests. */
  get openPage(): LobbyPage {
    return this.current;
  }

  /** A match you can start: icon, the short label, and what it actually is. */
  private modeCard(
    gamemode: string,
    label: string,
    blurb: string,
    icon: string | undefined,
    teams: string,
  ): HTMLButtonElement {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "sa-menu-btn sa-menu-card";
    card.dataset["gamemode"] = gamemode;
    card.append(iconElement(icon, teams));

    const text = document.createElement("span");
    text.className = "sa-menu-card-text";
    const name = document.createElement("span");
    name.className = "sa-menu-card-label";
    name.textContent = label;
    text.append(name);
    if (blurb) {
      const sub = document.createElement("span");
      sub.className = "sa-menu-card-blurb";
      sub.textContent = blurb;
      text.append(sub);
    }
    card.append(text);
    this.onPress(card, () => this.choose({ kind: "online", gamemode }));
    this.buttons.push({ el: card, online: true });
    return card;
  }

  /** A button that is not a match against others: a place you go, a page to open, a mission, or the way back. */
  private button(
    label: string,
    blurb: string,
    icon: string | undefined,
    onClick: () => void,
    kind = "sa-menu-destination",
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `sa-menu-btn ${kind}`;
    button.dataset["lobbyAction"] = label.toLowerCase();
    button.append(iconElement(icon));

    const text = document.createElement("span");
    text.className = "sa-menu-card-text";
    const name = document.createElement("span");
    name.className = "sa-menu-card-label";
    name.textContent = label;
    text.append(name);
    // A blank blurb gets NO element: an empty line still reserves its leading,
    // which is what made the Back chip as tall as a destination.
    if (blurb) {
      const sub = document.createElement("span");
      sub.className = "sa-menu-card-blurb";
      sub.textContent = blurb;
      text.append(sub);
    }
    button.append(text);

    this.onPress(button, onClick);
    this.buttons.push({ el: button, online: false });
    return button;
  }

  /**
   * Wire a click AND the press flash that answers it.
   *
   * The flash is an animation restarted by hand rather than a `:active` rule,
   * because the tap that opens a page hides the button it landed on — a
   * `:active` style would be torn off before it painted. Started on
   * `pointerdown` so a touch answers under the finger rather than after the
   * tap resolves; a keyboard activation (`detail === 0`) has no pointer phase,
   * so it flashes on the click itself.
   */
  private onPress(el: HTMLElement, onClick: () => void): void {
    const flash = (): void => {
      if ((el as HTMLButtonElement).disabled) return;
      el.classList.remove("sa-pressed");
      // Reading layout between the two is what restarts a running animation;
      // without it a second tap inside the flash does nothing visible.
      void el.offsetWidth;
      el.classList.add("sa-pressed");
    };
    el.addEventListener("pointerdown", flash);
    el.addEventListener("animationend", () => el.classList.remove("sa-pressed"));
    el.addEventListener("click", (event) => {
      if ((event as MouseEvent).detail === 0) flash();
      onClick();
    });
  }

  private renderHeader(state: AuthState): void {
    this.header.innerHTML = "";
    const chip = document.createElement("span");
    chip.className = "sa-menu-account";

    if (state.status === "authed") {
      const { displayName, level, credits } = state.profile;
      chip.append(
        span("name", displayName),
        span("sep", "·"),
        span("level", `Lv ${level}`),
        span("sep", "·"),
        span("credits", `${credits} cr`),
      );
      this.header.append(chip);
      if (state.profile.isGuest) {
        this.header.append(this.link("Upgrade account", () => this.callbacks.onAccountRequested("register")));
      }
      const logout = document.createElement("button");
      logout.textContent = "Log out";
      logout.className = "sa-screen-chip";
      logout.addEventListener("click", () => this.callbacks.onLogout());
      this.header.append(logout);
    } else {
      chip.classList.add("offline");
      chip.append(span("name", "Playing offline"));
      this.header.append(chip, this.link("Log in / Sign up", () => this.callbacks.onAccountRequested("login")));
    }

    const settings = document.createElement("button");
    settings.className = "sa-screen-icon-btn sa-icon-button";
    settings.textContent = "⚙";
    settings.title = "Settings";
    settings.setAttribute("aria-label", "Settings");
    settings.dataset["lobbySettings"] = "";
    settings.addEventListener("click", () => this.callbacks.onSettingsRequested());
    this.header.append(settings);

    this.applyOnlineButtonState(state.status === "authed");
  }

  private link(label: string, onClick: () => void): HTMLAnchorElement {
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = label;
    a.className = "sa-screen-link";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      onClick();
    });
    return a;
  }

  /**
   * Report the game server's reachability (the boot health probe, and any later
   * join that failed with a network error). The persistent badge explains that
   * mode buttons now launch local bot matches instead of authoritative rooms.
   */
  setServerOnline(online: boolean, detail = ""): void {
    this.serverHealth.set({ online, detail });
  }

  private renderServerHealth(online: boolean, detail = "", playersOnline?: number): void {
    this.offlineBadge.classList.toggle("visible", !online);
    // Parenthesised so the probe's own words read as an aside next to the
    // headline rather than running into it.
    this.offlineDetail.textContent = online || !detail ? "" : `(${detail})`;
    this.playersOnline = playersOnline;
    // applyOnlineButtonState re-renders the count: the same two facts (server
    // reachable, identity present) decide both, and splitting them is how they
    // got to disagree in the first place.
    this.applyOnlineButtonState(this.auth.getState().status === "authed");
    this.syncHealthRefreshTimer();
  }

  /**
   * "N PILOTS ONLINE", but only when this client is one of them.
   *
   * The header chip and this line are two claims about the same thing, and they
   * used to be able to disagree in one screenshot: "Playing offline" over
   * "3 PILOTS ONLINE" (finding 13). The count is a fact about a lobby the
   * player cannot enter without an identity, so it is gated on having one.
   *
   * The count includes this client (its own probe registers it), so a live
   * server never legitimately reports 0 — an absent or zero count means the
   * server is not counting, and the line simply stays empty.
   */
  private renderOnlineCount(): void {
    const health = this.serverHealth.current;
    const canPlayOnline = health.online && this.auth.getState().status === "authed";
    const count = this.playersOnline;
    this.onlineCount.textContent =
      canPlayOnline && count !== undefined && count > 0
        ? `${count} pilot${count === 1 ? "" : "s"} online`
        : "";
  }

  /**
   * A join attempt died because nothing answered. Raises the same badge the
   * boot probe uses and clears the busy state, so the player is never left
   * reading a raw `NetworkError when attempting to fetch resource.` toast.
   */
  showServerOffline(detail = ""): void {
    this.setServerOnline(false, detail);
    this.setBusy(false, SERVER_OFFLINE_MESSAGE);
  }

  private applyOnlineButtonState(authed: boolean): void {
    const serverUp = this.serverHealth.current.online;
    // The server is there but we have no identity for it: online play is off,
    // and — unlike the busy state — it stays off until the player does
    // something about it. That is the state the cards have to LOOK like.
    const locked = serverUp && !authed;
    for (const { el, online } of this.buttons) {
      if (!online) continue;
      el.disabled = locked;
      el.classList.toggle("locked", locked);
      el.title = !serverUp ? SERVER_OFFLINE_HINT : authed ? "" : ONLINE_LOCKED_NOTE;
    }
    this.lockedNote.hidden = !locked;
    this.renderOnlineCount();
  }

  private choose(choice: LobbyChoice): void {
    log.info("choice", choice);
    this.setBusy(true, choice.kind === "online" ? "Connecting…" : "");
    this.callbacks.onChoose(choice);
  }

  setBusy(busy: boolean, message = ""): void {
    const authed = this.auth.getState().status === "authed";
    for (const { el, online } of this.buttons) {
      el.disabled = busy || (online && this.serverHealth.current.online && !authed);
    }
    this.status.textContent = message;
  }

  showError(message: string): void {
    this.setBusy(false, `⚠ ${message}`);
  }

  show(): void {
    this.root.style.display = "flex";
    // The main menu is always the ROOT menu. Arriving from a match, the Hangar
    // or the Shop and finding the page you last opened still standing reads
    // as the game having lost its place.
    this.open("root");
    this.setBusy(false, "");
    void this.serverHealth.refresh();
    this.syncHealthRefreshTimer();
    this.callbacks.onVisibilityChange?.(true);
  }
  /** Whether the menu is the screen currently on show. */
  get visible(): boolean {
    return this.root.style.display !== "none";
  }

  hide(): void {
    this.root.style.display = "none";
    this.stopHealthRefreshTimer();
    this.callbacks.onVisibilityChange?.(false);
  }
  dispose(): void {
    this.unsubscribeAuth();
    this.unsubscribeHealth();
    this.unsubscribeTheme?.();
    this.stopHealthRefreshTimer();
    this.root.remove();
  }

  private syncHealthRefreshTimer(): void {
    const visible = this.root.style.display !== "none";
    if (!visible || this.serverHealth.current.online) {
      this.stopHealthRefreshTimer();
      return;
    }
    if (this.healthRefreshTimer) return;
    this.healthRefreshTimer = setInterval(() => void this.serverHealth.refresh(), OFFLINE_HEALTH_REFRESH_MS);
  }

  private stopHealthRefreshTimer(): void {
    if (this.healthRefreshTimer) clearInterval(this.healthRefreshTimer);
    this.healthRefreshTimer = null;
  }
}

function page(name: LobbyPage): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "sa-menu-page";
  el.dataset["page"] = name;
  return el;
}

function heading(text: string): HTMLHeadingElement {
  const el = document.createElement("h2");
  el.className = "sa-menu-group-title";
  el.textContent = text;
  return el;
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

/** The pulsing status lamp on the offline badge. */
function dot(): HTMLSpanElement {
  const el = span("dot", "");
  el.setAttribute("aria-hidden", "true");
  return el;
}
