// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigService, GamemodeConfig } from "@space-arena/shared";
import type { AuthService, AuthState } from "../../core/AuthService.js";
import { ServerHealthState } from "../../core/serverHealth.js";
import { markMissionCompleted } from "../tutorial/tutorialProgress.js";
import { Lobby, OFFLINE_HEALTH_REFRESH_MS } from "./Lobby.js";

const authed = {
  status: "authed",
  profile: { displayName: "Pilot", level: 1, credits: 0, isGuest: false },
} as AuthState;

function configs(): ConfigService {
  const duel = {
    id: "gamemode.duel-1v1",
    type: "gamemode",
    version: 1,
    name: "Duel",
  } as GamemodeConfig;
  return {
    get: () => undefined,
    getAll: (type: string) => (type === "gamemode" ? [duel] : []),
  } as unknown as ConfigService;
}

/** Config service shaped like shipped online modes, including authored bot rosters. */
function practiceConfigs(): ConfigService {
  const modes = [
    {
      id: "gamemode.practice-bots-1v1",
      type: "gamemode",
      version: 1,
      name: "Skirmish 1v1",
      teams: "1v1",
      launch: "online",
      menu: { group: "Deathmatch", label: "Duel", order: 1 },
      bots: { defaultProfile: "bot.rookie", roster: [{ profile: "bot.rookie", team: 1, count: 1 }] },
    },
    {
      id: "gamemode.practice-bots",
      type: "gamemode",
      version: 1,
      name: "Skirmish 2v2",
      teams: "2v2",
      launch: "online",
      menu: { group: "Team Deathmatch", label: "2v2", blurb: "Fast pairs", order: 1 },
      bots: {
        defaultProfile: "bot.rookie",
        roster: [
          { profile: "bot.rookie", team: 0, count: 1 },
          { profile: "bot.rookie", team: 1, count: 2 },
        ],
      },
    },
  ] as unknown as GamemodeConfig[];
  return {
    get: () => undefined,
    getAll: (type: string) => (type === "gamemode" ? modes : []),
  } as unknown as ConfigService;
}

function auth(state: AuthState = authed): AuthService {
  return {
    getState: () => state,
    onChange: () => () => undefined,
  } as unknown as AuthService;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.replaceChildren();
});

/** Every mode card on screen, in DOM order. */
function cards(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>(".sa-menu-card")];
}

describe("Lobby mode grid", () => {
  function mount(onChoose: () => void): Lobby {
    return new Lobby(document.body, practiceConfigs(), auth(), new ServerHealthState(vi.fn()), {
      onChoose,
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested: vi.fn(),
      onSettingsRequested: vi.fn(),
    });
  }

  it("files each mode under its authored group, in pack order", () => {
    const lobby = mount(vi.fn());
    const groups = [...document.querySelectorAll<HTMLElement>(".sa-menu-group")];
    expect(groups.map((g) => g.dataset["group"])).toEqual(["deathmatch", "team deathmatch"]);
    expect(cards().map((c) => c.dataset["gamemode"])).toEqual([
      "gamemode.practice-bots-1v1",
      "gamemode.practice-bots",
    ]);
    expect(cards().every((c) => !c.disabled)).toBe(true);
    lobby.hide();
  });

  it("shows the short label and its blurb, not the mode's full name", () => {
    // The group heading already says "Team Deathmatch"; repeating it on the card
    // is how a menu ends up reading "Team Deathmatch / Skirmish 2v2".
    const lobby = mount(vi.fn());
    const card = document.querySelector<HTMLElement>('[data-gamemode="gamemode.practice-bots"]')!;
    expect(card.querySelector(".sa-menu-card-label")?.textContent).toBe("2v2");
    expect(card.querySelector(".sa-menu-card-blurb")?.textContent).toBe("Fast pairs");
    expect(card.textContent).not.toContain("Skirmish");
    lobby.hide();
  });

  it("draws an icon on every card", () => {
    const lobby = mount(vi.fn());
    expect(cards().every((c) => c.querySelector(".sa-menu-icon svg") !== null)).toBe(true);
    lobby.hide();
  });

  it("leaves a hidden mode off the grid — it ships as a fixture, not a destination", () => {
    const modes = [
      { id: "gamemode.duel-1v1", type: "gamemode", version: 1, name: "Duel", teams: "1v1", launch: "online" },
      {
        id: "gamemode.practice-bots-1v1",
        type: "gamemode",
        version: 1,
        name: "Skirmish 1v1",
        teams: "1v1",
        launch: "online",
        hidden: true,
      },
    ] as unknown as GamemodeConfig[];
    const lobby = new Lobby(
      document.body,
      { get: () => undefined, getAll: (type: string) => (type === "gamemode" ? modes : []) } as unknown as ConfigService,
      auth(),
      new ServerHealthState(vi.fn()),
      {
        onChoose: vi.fn(),
        onLogout: vi.fn(),
        onAccountRequested: vi.fn(),
        onHangarRequested: vi.fn(),
        onShopRequested: vi.fn(),
        onSettingsRequested: vi.fn(),
      },
    );
    expect(cards().map((c) => c.dataset["gamemode"])).toEqual(["gamemode.duel-1v1"]);
    lobby.hide();
  });

  it("routes every mode through the same online join path", () => {
    // One lobby per click: choosing sets the busy guard that disables the whole
    // grid, so a second click on the same instance is correctly a no-op.
    for (const gamemode of ["gamemode.practice-bots-1v1", "gamemode.practice-bots"]) {
      const onChoose = vi.fn();
      const lobby = mount(onChoose);
      document.querySelector<HTMLButtonElement>(`[data-gamemode="${gamemode}"]`)!.click();
      expect(onChoose).toHaveBeenCalledWith({ kind: "online", gamemode });
      lobby.hide();
      document.body.replaceChildren();
    }
  });
});

describe("Lobby pages", () => {
  function mount(onChoose = vi.fn(), configs = tutorialConfigs()): Lobby {
    return new Lobby(document.body, configs, auth(), new ServerHealthState(vi.fn().mockResolvedValue({ online: true, detail: "" })), {
      onChoose,
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested: vi.fn(),
      onSettingsRequested: vi.fn(),
    });
  }
  const page = (name: string): HTMLElement => document.querySelector<HTMLElement>(`.sa-menu-page[data-page="${name}"]`)!;
  const gate = (name: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`.sa-menu-gate[data-lobby-action="${name}"]`)!;

  it("opens on one question, Solo or Multiplayer, with no mode in sight", () => {
    const lobby = mount();
    const gates = [...document.querySelectorAll<HTMLElement>(".sa-menu-gate .sa-menu-card-label")];
    expect(gates.map((label) => label.textContent)).toEqual(["Solo", "Multiplayer"]);
    // The modes exist — they are built once and hidden, so the online gate can
    // still reach them — but no page is open.
    expect(page("root").hidden).toBe(false);
    expect(page("root").querySelector(".sa-menu-card")).toBeNull();
    expect(page("solo").hidden && page("multiplayer").hidden).toBe(true);
    expect(gate("multiplayer").textContent).toContain("Deathmatch, Team Deathmatch");
    lobby.hide();
  });

  it("says which build it is, on every page", () => {
    mount();
    const shown = document.querySelector<HTMLElement>(".lobby-overlay > .sa-menu-version")!;
    expect(shown.textContent).toMatch(/^(dev|v\d+\.\d+\.\d+ · \d{4}-\d\d-\d\d \d\d:\d\d UTC)$/);
  });

  it("shows one answer at a time, and comes back from either", () => {
    const lobby = mount();
    for (const name of ["solo", "multiplayer"] as const) {
      gate(name).click();
      expect(lobby.openPage).toBe(name);
      for (const each of ["root", "solo", "multiplayer"]) expect(page(each).hidden).toBe(each !== name);
      page(name).querySelector<HTMLButtonElement>(".sa-menu-back")!.click();
      expect(lobby.openPage).toBe("root");
      expect(page("root").hidden).toBe(false);
    }
    lobby.hide();
  });

  it("launches the mode on the page, not the button that opened it", () => {
    const onChoose = vi.fn();
    const lobby = mount(onChoose);
    gate("multiplayer").click();
    expect(onChoose).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>('[data-gamemode="gamemode.practice-bots-1v1"]')!.click();
    expect(onChoose).toHaveBeenCalledWith({ kind: "online", gamemode: "gamemode.practice-bots-1v1" });
    lobby.hide();
  });

  it("offers no answer the pack cannot keep", () => {
    const none = { get: () => undefined, getAll: () => [] } as unknown as ConfigService;
    const lobby = mount(vi.fn(), none);
    expect(document.querySelectorAll(".sa-menu-gate")).toHaveLength(0);
    lobby.hide();
  });

  it("comes back to the ROOT menu, whatever was open when the player left", () => {
    // Arriving from a match or the Hangar and finding a page still standing
    // reads as the game having lost its place.
    const lobby = mount();
    gate("multiplayer").click();
    lobby.hide();
    lobby.show();
    expect(lobby.openPage).toBe("root");
    expect(page("root").hidden).toBe(false);
    lobby.hide();
  });

  it("flashes a pressed button, so a tap that changes the screen still answers", () => {
    const lobby = mount();
    const button = gate("solo");
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(button.classList.contains("sa-pressed")).toBe(true);
    // The class is what the animation hangs off; it clears when that ends, or
    // the next press would find it already applied and never restart.
    button.dispatchEvent(new Event("animationend", { bubbles: true }));
    expect(button.classList.contains("sa-pressed")).toBe(false);
    lobby.hide();
  });
});

/** The practice modes plus the tutorial config the menu button is generated from. */
function tutorialConfigs(...tutorials: unknown[]): ConfigService {
  const base = practiceConfigs();
  const basics = { id: "tutorial.basics", type: "tutorial", version: 1 };
  return {
    get: () => undefined,
    getAll: (type: string) =>
      type === "tutorial" ? (tutorials.length ? tutorials : [basics]) : (base.getAll as (t: string) => unknown[])(type),
  } as unknown as ConfigService;
}

describe("Lobby solo page", () => {
  function mount(configs: ConfigService, onChoose: () => void): Lobby {
    return new Lobby(document.body, configs, auth(), new ServerHealthState(vi.fn().mockResolvedValue({ online: true, detail: "" })), {
      onChoose,
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested: vi.fn(),
      onSettingsRequested: vi.fn(),
    });
  }

  it("is a destination, not a mode card — it is a place you go, not a match", () => {
    const lobby = mount(tutorialConfigs(), vi.fn());
    expect(cards().map((c) => c.dataset["gamemode"])).not.toContain(undefined);
    const destinations = [...document.querySelectorAll<HTMLElement>(".sa-menu-destination")];
    expect(destinations.map((d) => d.dataset["lobbyAction"])).toEqual(["hangar", "shop", "tutorial"]);
    expect(destinations[2]!.closest<HTMLElement>(".sa-menu-page")!.dataset["page"]).toBe("solo");
    lobby.hide();
  });

  it("launches the tutorial, and never gates on the game server", () => {
    const onChoose = vi.fn();
    const lobby = mount(tutorialConfigs(), onChoose);
    const button = document.querySelector<HTMLButtonElement>('[data-lobby-action="tutorial"]')!;
    expect(button.disabled).toBe(false);
    button.click();
    expect(onChoose).toHaveBeenCalledWith({ kind: "tutorial" });
    lobby.hide();
  });

  it("lists the campaign in its authored order, and says what is won and what is next", () => {
    localStorage.clear();
    const mission = (id: string, label: string, order: number) => ({ id, type: "tutorial", version: 1, menu: { label, blurb: `${label} calls`, order } });
    const pack = tutorialConfigs(mission("tutorial.mars", "Mars", 2), mission("tutorial.moon", "The Moon", 1));
    const onChoose = vi.fn();
    const lobby = mount(pack, onChoose);
    const missions = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('[data-page="solo"] .sa-menu-mission')];
    const read = (selector: string) => missions().map((card) => card.querySelector(selector)!.textContent);
    expect(read(".sa-menu-card-label")).toEqual(["The Moon", "Mars"]);
    expect(read(".sa-menu-card-blurb")).toEqual(["The Moon calls", "Mars calls"]);
    expect(read(".sa-menu-mission-badge")).toEqual(["1", "2"]);
    expect(read(".sa-menu-mission-note")).toEqual(["Next mission", ""]);
    // Nothing is locked: the story has an order, the player does not have to.
    expect(missions().every((card) => !card.disabled)).toBe(true);
    missions()[1]!.click();
    expect(onChoose).toHaveBeenCalledWith({ kind: "tutorial", id: "tutorial.mars" });
    // A mission is not flight school: on its own it raises no Tutorial entry.
    expect(document.querySelector('[data-lobby-action="tutorial"]')).toBeNull();

    // Won while the menu was away, and shown when it comes back.
    markMissionCompleted("tutorial.moon");
    lobby.hide();
    lobby.show();
    expect(read(".sa-menu-mission-badge")).toEqual(["✓", "2"]);
    expect(read(".sa-menu-mission-note")).toEqual(["Completed", "Next mission"]);
    lobby.hide();
    localStorage.clear();
  });

  it("is absent from a content pack that ships no tutorial", () => {
    const lobby = mount(practiceConfigs(), vi.fn());
    expect(document.querySelector('[data-lobby-action="tutorial"]')).toBeNull();
    lobby.hide();
  });

  it("excludes the offline tutorial gamemode from the online rows", () => {
    const modes = [
      {
        id: "gamemode.practice-bots-1v1",
        type: "gamemode",
        version: 1,
        name: "Skirmish 1v1",
        launch: "online",
        bots: { defaultProfile: "bot.rookie", roster: [{ profile: "bot.rookie", team: 1, count: 1 }] },
      },
      { id: "gamemode.tutorial", type: "gamemode", version: 1, name: "Flight School", launch: "offline" },
    ] as unknown as GamemodeConfig[];
    const lobby = mount(
      {
        get: () => undefined,
        getAll: (type: string) => (type === "gamemode" ? modes : []),
      } as unknown as ConfigService,
      vi.fn(),
    );
    const labels = [...document.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).not.toContain("Flight School");
    expect(labels).toContain("Skirmish 1v1");
    lobby.hide();
  });
});

describe("Lobby destinations", () => {
  it("offers SHOP beside the Hangar, both usable without an account", () => {
    const onShopRequested = vi.fn();
    new Lobby(document.body, practiceConfigs(), auth(), new ServerHealthState(vi.fn()), {
      onChoose: vi.fn(),
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested,
      onSettingsRequested: vi.fn(),
    });
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".sa-menu-destination")];
    expect(buttons.map((b) => b.querySelector(".sa-menu-card-label")?.textContent)).toEqual(["Hangar", "Shop"]);
    // The coach mark finds its destinations by these hooks, not by label.
    expect(buttons.map((b) => b.dataset["lobbyAction"])).toEqual(["hangar", "shop"]);
    // The ledger is local without a login, so the shop never gates on the server.
    expect(buttons.every((b) => !b.disabled)).toBe(true);
    buttons[1]!.click();
    expect(onShopRequested).toHaveBeenCalledTimes(1);
  });
});

describe("Lobby server health", () => {
  it("keeps modes playable locally while offline, then clears the badge when the server returns", async () => {
    vi.useFakeTimers();
    const probe = vi
      .fn()
      .mockResolvedValueOnce({ online: false, detail: "not ready" })
      .mockResolvedValueOnce({ online: true, detail: "" });
    const health = new ServerHealthState(probe);
    health.set({ online: false, detail: "boot probe failed" });
    const lobby = new Lobby(
      document.body,
      configs(),
      auth(),
      health,
      {
        onChoose: vi.fn(),
        onLogout: vi.fn(),
        onAccountRequested: vi.fn(),
        onHangarRequested: vi.fn(),
        onShopRequested: vi.fn(),
        onSettingsRequested: vi.fn(),
      },
    );
    lobby.hide();
    lobby.show();
    await vi.advanceTimersByTimeAsync(0);

    const badge = document.querySelector<HTMLElement>("[data-server-offline]")!;
    const duel = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Duel",
    )!;
    expect(badge.classList.contains("visible")).toBe(true);
    expect(duel.disabled).toBe(false);
    expect(duel.title).toContain("locally against bots");

    await vi.advanceTimersByTimeAsync(OFFLINE_HEALTH_REFRESH_MS);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(badge.classList.contains("visible")).toBe(false);
    expect(duel.disabled).toBe(false);
  });

  it("never claims pilots are online while the header says you are not", async () => {
    // Finding 13: the chip read "Playing offline" and the line under the title
    // read "3 PILOTS ONLINE", in one screenshot. The count is a fact about a
    // lobby you cannot enter without an identity, so it is gated on having one.
    vi.useFakeTimers();
    const health = new ServerHealthState(vi.fn().mockResolvedValue({ online: true, detail: "", playersOnline: 3 }));
    const anonymous = new Lobby(document.body, configs(), auth({ status: "anonymous" } as AuthState), health, {
      onChoose: vi.fn(),
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested: vi.fn(),
      onSettingsRequested: vi.fn(),
    });
    health.set({ online: true, detail: "", playersOnline: 3 });
    const count = (): string => document.querySelector<HTMLElement>(".sa-menu-online-count")!.textContent!;
    expect(document.querySelector(".sa-menu-account")!.textContent).toContain("Playing offline");
    expect(count()).toBe("");
    anonymous.dispose();
    document.body.replaceChildren();

    const signedIn = new Lobby(document.body, configs(), auth(), health, {
      onChoose: vi.fn(),
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested: vi.fn(),
      onSettingsRequested: vi.fn(),
    });
    expect(count()).toBe("3 pilots online");
    // …and it goes away with the server, not just with the account.
    health.set({ online: false, detail: "could not be reached", playersOnline: 3 });
    expect(count()).toBe("");
    signedIn.dispose();
  });

  it("lets an anonymous pilot launch a mode when no server is available", () => {
    const health = new ServerHealthState(vi.fn());
    health.set({ online: false, detail: "static host" });
    const onChoose = vi.fn();
    new Lobby(
      document.body,
      configs(),
      auth({ status: "anonymous" } as AuthState),
      health,
      {
        onChoose,
        onLogout: vi.fn(),
        onAccountRequested: vi.fn(),
        onHangarRequested: vi.fn(),
        onShopRequested: vi.fn(),
        onSettingsRequested: vi.fn(),
      },
    );
    const duel = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Duel",
    )!;
    expect(duel.disabled).toBe(false);
    duel.click();
    expect(onChoose).toHaveBeenCalledWith({ kind: "online", gamemode: "gamemode.duel-1v1" });
  });
});

/**
 * Finding 12: "Skip (offline practice)" against a REACHABLE server leaves the
 * pilot unauthed, and every mode card came back disabled while rendering
 * identically to a live one — the only explanation a `title` tooltip, which a
 * phone cannot show at all.
 */
describe("Lobby online gate", () => {
  function mount(state: AuthState): Lobby {
    const health = new ServerHealthState(vi.fn());
    health.set({ online: true, detail: "" });
    return new Lobby(document.body, practiceConfigs(), auth(state), health, {
      onChoose: vi.fn(),
      onLogout: vi.fn(),
      onAccountRequested: vi.fn(),
      onHangarRequested: vi.fn(),
      onShopRequested: vi.fn(),
      onSettingsRequested: vi.fn(),
    });
  }
  const notes = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("[data-lobby-locked]")];

  it("makes an unplayable card LOOK unplayable, and says why in the open", () => {
    const lobby = mount({ status: "anonymous" } as AuthState);
    expect(cards().every((c) => c.disabled && c.classList.contains("locked"))).toBe(true);
    // One line for the page, under the cards it explains.
    expect(notes()).toHaveLength(1);
    expect(notes()[0]!.hidden).toBe(false);
    expect(notes()[0]!.textContent).toContain("Log in to play online");
    // The tooltip stays for a mouse — it is just no longer the only channel.
    expect(cards()[0]!.title).toContain("Log in to play online");
    lobby.dispose();
  });

  it("leaves signed-in cards alone", () => {
    const lobby = mount(authed);
    expect(cards().some((c) => c.classList.contains("locked"))).toBe(false);
    expect(notes().every((n) => n.hidden)).toBe(true);
    lobby.dispose();
  });

  it("does not dress a busy card as locked — busy is a moment, this is a state", () => {
    const lobby = mount(authed);
    lobby.setBusy(true, "Connecting…");
    expect(cards().every((c) => c.disabled)).toBe(true);
    expect(cards().some((c) => c.classList.contains("locked"))).toBe(false);
    lobby.dispose();
  });
});
