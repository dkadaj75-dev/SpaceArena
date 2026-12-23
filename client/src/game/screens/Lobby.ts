import {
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
import { GROUP_ICON, iconElement } from "./menuIcons.js";
import { menuGroups } from "./menuModes.js";
import type { MenuTheme } from "./menuTheme.js";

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

/**
 * The tutorial's own menu entry closes the single Play list; preceding mode
 * rows are online and share one launch path.
 */
const TUTORIAL_LABEL = "Tutorial";

/**
 * Why a drawer full of mode cards refuses to open a match.
 *
 * "Skip (offline practice)" against a REACHABLE server leaves you unauthed, so
 * every mode card comes back disabled — and the only explanation used to be a
 * `title` tooltip, which a phone cannot show at all (finding 12). This line
 * says it in the open, and names the two places that ARE playable without an
 * account, since the link that got you here promised offline practice.
 */
const ONLINE_LOCKED_NOTE =
  "Log in to play online — offline practice is in the Tutorial and the Hangar.";

/**
 * Main menu (ROADMAP §7 2.8 client, restyled by §10 5.8).
 *
 * Structure is deliberately data-first: the layout is fixed but
 * the mode cards in the Play list are generated from the gamemode configs, so
 * a content pack that adds a mode gets a menu entry with no code change. The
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
  /** Root view: the category buttons. */
  private readonly play: HTMLDivElement;
  /** Root view: Hangar / Shop / Tutorial. */
  private readonly destinations: HTMLDivElement;
  /** One built-and-hidden panel of mode cards per authored group, by title. */
  private readonly groupPanels = new Map<string, HTMLDivElement>();
  /** One "log in to play online" line per drawer, raised with the gate itself. */
  private readonly lockedNotes: HTMLDivElement[] = [];
  /** Which group's modes are open, or null for the root menu. */
  private openGroup: string | null = null;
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

    // Built before buildSections() so the Online section can adopt it as its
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
    this.play = document.createElement("div");
    this.destinations = document.createElement("div");
    this.buildSections();

    this.status = document.createElement("div");
    this.status.className = "sa-screen-status";
    this.root.append(this.status);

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

  /**
   * The Play grid, then the destinations row.
   *
   * Modes are grouped by their authored `menu.group` — the sections' SHAPE is
   * fixed here, their content is not, so a pack that adds a mode still gets a
   * menu entry with no code change. Destinations (Hangar, Shop, Tutorial) are
   * deliberately a different shape from modes: they are places you go, not
   * matches you start, and a player should never have to read a label to tell
   * the two apart.
   */
  private buildSections(): void {
    const gamemodes = this.configs.getAll<GamemodeConfig>("gamemode");

    // The badge is about the SERVER, not about one group, so it sits above the
    // whole grid rather than inside it — as a child of the wrapping grid it
    // shared a row with the first group and sat on its heading.
    this.sections.append(this.offlineBadge);

    // ROOT: one button per authored group, not one per mode. The groups still
    // come from `gamemode.menu.group`, so a pack that adds a category gets a
    // button with no code change — the same property the flat grid had.
    this.play.className = "sa-menu-play";
    this.sections.append(this.play);

    const drawers = document.createElement("div");
    drawers.className = "sa-menu-modes";

    for (const group of menuGroups(gamemodes)) {
      const key = group.title.toLowerCase();
      this.play.append(
        this.destination(
          group.title,
          modeCountLabel(group.modes.length),
          GROUP_ICON[key] ?? group.modes[0]?.icon,
          () => this.openModes(group.title),
          "sa-menu-category",
        ),
      );

      // DRAWER: built now and hidden, never on demand — `setBusy` and the
      // online gate walk one fixed list of buttons, and cards that only existed
      // while their drawer was open would fall out of it.
      const box = document.createElement("div");
      box.className = "sa-menu-group";
      box.dataset["group"] = key;
      box.hidden = true;

      const heading = document.createElement("h2");
      heading.className = "sa-menu-group-title";
      heading.textContent = group.title;
      box.append(heading);

      const cards = document.createElement("div");
      cards.className = "sa-menu-cards";
      for (const mode of group.modes) {
        cards.append(this.modeCard(mode.id, mode.label, mode.blurb, mode.icon, mode.teams));
      }
      box.append(cards);

      // Under the cards it explains, not above them: the reason a card is dead
      // belongs where the finger already is.
      const lockedNote = document.createElement("div");
      lockedNote.className = "sa-menu-locked-note";
      lockedNote.dataset["lobbyLocked"] = "";
      lockedNote.textContent = ONLINE_LOCKED_NOTE;
      lockedNote.hidden = true;
      box.append(lockedNote);
      this.lockedNotes.push(lockedNote);

      box.append(
        this.destination("Back", "", "back", () => this.openModes(null), "sa-menu-back"),
      );

      this.groupPanels.set(group.title, box);
      drawers.append(box);
    }
    // A tutorial that authors its own menu entry is something to play, not a
    // lesson: it sits with the modes and needs neither an account nor a server.
    for (const { id, menu } of this.configs.getAll<TutorialConfig>("tutorial")) {
      if (!menu) continue;
      const entry = this.destination(menu.label, menu.blurb, "solo", () => this.choose({ kind: "tutorial", id }), "sa-menu-category");
      this.play.append(entry);
    }
    this.sections.append(drawers);

    this.destinations.className = "sa-menu-destinations";
    this.destinations.append(
      this.destination("Hangar", "Fit and paint your ship", "hangar", () => this.callbacks.onHangarRequested()),
      // Offline-capable like the Hangar: the ledger is local without an account,
      // so a pilot with no login can still buy (contract §3).
      this.destination("Shop", "Hulls, modules, skins", "shop", () => this.callbacks.onShopRequested()),
    );
    // The tutorial is a content config, so a pack without it has no button.
    if (this.hasTutorial()) {
      this.destinations.append(
        this.destination(TUTORIAL_LABEL, "Learn to fly", "tutorial", () => this.choose({ kind: "tutorial" })),
      );
    }
    this.sections.append(this.destinations);
    this.openModes(null);
  }

  /**
   * Swap between the root menu and one group's modes. `null` is the root.
   *
   * Everything the root offers hides together — categories AND destinations —
   * so the drawer is the only thing to answer. The header stays: the account
   * chip and the settings gear are about the player, not about this screen.
   */
  private openModes(group: string | null): void {
    this.openGroup = group !== null && this.groupPanels.has(group) ? group : null;
    const atRoot = this.openGroup === null;
    this.play.hidden = !atRoot;
    this.destinations.hidden = !atRoot;
    for (const [title, panel] of this.groupPanels) panel.hidden = title !== this.openGroup;
    this.sections.dataset["view"] = atRoot ? "root" : "modes";
  }

  /** Which group's modes are open, or null at the root. Exposed for tests. */
  get openModeGroup(): string | null {
    return this.openGroup;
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

  /**
   * A button that is not a match: a place you go, a category to open, or the
   * way back out of one. `extraClass` styles it as a category card or as the
   * small Back chip without duplicating the markup three times.
   */
  private destination(
    label: string,
    blurb: string,
    icon: string | undefined,
    onClick: () => void,
    extraClass = "",
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `sa-menu-btn ${extraClass || "sa-menu-destination"}`;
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
   * because the tap that opens a drawer hides the button it landed on — a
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

  /** Whether this pack ships a tutorial for the button to launch. */
  private hasTutorial(): boolean {
    return this.configs.getAll<TutorialConfig>("tutorial").some((tutorial) => !tutorial.menu);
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
    for (const note of this.lockedNotes) note.hidden = !locked;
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
    // or the Shop and finding the drawer you last opened still standing reads
    // as the game having lost its place.
    this.openModes(null);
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

/** "3 modes" under a category button — what the drawer holds, before opening it. */
function modeCountLabel(count: number): string {
  return count === 1 ? "1 mode" : `${count} modes`;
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
