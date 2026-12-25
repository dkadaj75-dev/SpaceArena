import { expect, test } from "@playwright/test";

/**
 * End-to-end smoke test (ROADMAP §11 6.1).
 *
 * One test, one sequential journey through the whole client:
 *   guest login → lobby → hangar (fit a module, which IS the save) → lobby →
 *   practice match (take the controls, raise the shield, shoot, quit from the
 *   settings) → lobby →
 *   duel, seen through to its results → lobby.
 *
 * Everything is driven through real UI affordances and real player input. The
 * only concession to headless CI is `window.__debug.forceFrame()` (installed by
 * client/src/main.ts in DEV), because a headless page's own rAF is throttled: it
 * runs the exact same `renderFrame()` the rAF loop runs. It does not speed the
 * match up — every mode launches online, so the server keeps the clock.
 */

// --- Shapes of the DEV debug surface we touch (see client/src/main.ts) ---

interface DebugSnapshot {
  phase: string;
  elapsed: number;
  /** Living ships only: a destroyed one is absent until it respawns. */
  ships: { id: number; throttle: number; launchLocked?: boolean }[];
}

interface WireList<T> {
  forEach(visit: (item: T) => void): void;
}

interface WirePlayer {
  entityId: number;
  modules: WireList<{ moduleId: string; state: number }>;
}

interface DebugSession {
  playerId: number;
  curSnapshot: DebugSnapshot;
  /** The room's messages, before the session has done anything with them. */
  net: {
    /** One granted shot. */
    onFireEvent: ((event: { shooterEntityId: number }) => void) | null;
    /** One state patch. */
    onState: ((state: { players: WireList<WirePlayer> }) => void) | null;
  };
}

interface DebugApi {
  /** Runs one full render frame (sim tick + HUD/view sync) with an explicit dt. */
  forceFrame(dtMs?: number): void;
  readonly session?: DebugSession;
}

/** Effects of the pilot's controls, counted as the server reports them. */
interface Seen {
  shieldUp: number;
  shots: number;
}

interface PumpResult {
  ok: boolean;
  reason?: string;
  frames: number;
  phase: string;
  simSeconds: number;
}

// Two real-time matches under software rendering: give the journey headroom
// beyond the config's default 120s.
test.setTimeout(480_000);
// Every pixel is drawn on the CPU here, so draw fewer than the default 1280x720.
test.use({ viewport: { width: 960, height: 540 } });

test("guest can log in, fit a ship, play two matches and return to the lobby", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    // The client's render watchdog, reporting that no frame was drawn for a few
    // seconds. Under a software rasterizer that is a fact about the machine. Its
    // other verdicts (occluded, blank, no meshes) are real faults and still fail.
    if (msg.text().includes("black canvas verdict [stalled]")) return;
    if (msg.type() === "error") consoleErrors.push(`console: ${msg.text()}`);
  });
  // The setting a player on a weak machine would pick: this one has no GPU.
  await page.addInitScript(() => localStorage.setItem("sa.quality", "low"));

  // ---------------------------------------------------------------- 1. login
  // `?login=1` suppresses main.ts's DEV auto-login so the real guest flow runs.
  await page.goto("/?login=1");

  // The launch fullscreen offer is a real modal over the first screen — a
  // player answers it before anything else, and so does this pilot. ("Not now":
  // requestFullscreen inside a headless run has nothing useful to do.)
  const fullscreenPrompt = page.locator(".sa-fullscreen-prompt");
  await expect(fullscreenPrompt).toBeVisible();
  await fullscreenPrompt.getByText("Not now", { exact: true }).click();
  await expect(fullscreenPrompt).toBeHidden();

  const authOverlay = page.locator(".auth-overlay");
  await expect(authOverlay).toBeVisible();
  await authOverlay.getByRole("button", { name: "Play as Guest", exact: true }).click();

  const lobby = page.locator(".lobby-overlay");
  await expect(lobby).toBeVisible();
  // Guest header: credits chip + the "upgrade this throwaway account" link.
  await expect(lobby.locator(".sa-menu-account .credits")).toHaveText(/^\d+ cr$/);
  await expect(lobby.getByText("Upgrade account", { exact: true })).toBeVisible();

  // --------------------------------------------------------------- 2. hangar
  // By the stable data hook, not by accessible name: the destination button's
  // name is the label PLUS its blurb, uppercased by CSS ("HANGAR Fit and paint
  // your ship"), so a role/name locator would drift with the copy.
  await lobby.locator('.sa-menu-destination[data-lobby-action="hangar"]').click();

  const hangar = page.locator(".hangar-panel");
  await expect(hangar).toBeVisible();
  // One tile per socket: the mounts on the hull, then the systems inside it.
  const weaponTiles = hangar.locator('.hangar-slot[data-kind="hardpoint"]');
  const internalTiles = hangar.locator('.hangar-slot[data-kind="internal"]');
  await expect(weaponTiles).not.toHaveCount(0);
  await expect(internalTiles).not.toHaveCount(0);

  // Arrows over the 3D stage step the bay (a drag only turns the ship) — browsing
  // only, so the hull on screen changes and nothing else. Stepping runs a slide
  // transition first, so this waits for the name rather than expecting it on the
  // next frame; the arrow is disabled for the duration, so Playwright's own
  // actionability wait is what keeps the steps from overlapping.
  const stage = page.locator(".hangar-overlay > .hangar-stage");
  const nextShip = stage.locator(".hangar-stage-arrow.next");
  const currentShipName = stage.locator(".hangar-ship-name");
  const stepShip = async (): Promise<void> => {
    const seen = (await currentShipName.textContent()) ?? "";
    await nextShip.click();
    await expect(currentShipName).not.toHaveText(seen);
  };
  const before = await currentShipName.textContent();
  await nextShip.click();
  await expect(currentShipName).not.toHaveText(before ?? "");

  // Walk the bay round to the heavy one: its stock fit carries the shield the
  // match phase below raises.
  for (let step = 0; step < 6; step++) {
    if (((await currentShipName.textContent()) ?? "").includes("BRAWLER")) break;
    await stepShip();
  }
  await expect(currentShipName).toHaveText("BRAWLER");

  // Browsing is not choosing: making this hull the one you fly is a separate,
  // explicit act. A fresh guest owns only the starter light hull (2026-08-08
  // shop), so the panel offers the purchase first — the buy step is real, only
  // the cost is not. Once it is theirs, the stage offers to fly it.
  await hangar.locator(".hangar-buy").click();
  await stage.getByRole("button", { name: "★ Fly this ship" }).click();
  await expect(stage.locator(".hangar-badge.main")).toBeVisible();

  // ----------------------------------------------------------- 3. fit a slot
  const slot = weaponTiles.first();
  const slotLabel = slot.locator(".hangar-slot-label");
  // Ships arrive pre-filled from their `defaultFitting`. Remember what is here,
  // so the match below is flown on the same stock guns it was tuned around.
  await expect(slot).toHaveClass(/\bfilled\b/);
  const stockModule = (await slot.getAttribute("data-module")) ?? "";
  expect(stockModule).not.toBe("");

  // Every mount is marked on the ship itself. Pressing its tile brings that mount
  // up close, over the list of everything that fits it.
  await expect(stage.locator(".hangar-mark")).toHaveCount(await weaponTiles.count());
  await slot.click();
  const wholeShip = stage.locator(".hangar-whole");
  await expect(wholeShip).toBeVisible();
  await expect(hangar.locator(".hangar-card-stat").first()).not.toBeEmpty();

  // Empty the slot first: that makes "the slot gained `filled`" a real change.
  await hangar.locator(".hangar-remove").click();
  await expect(slot).not.toHaveClass(/\bfilled\b/);
  await expect(slotLabel).toHaveText("Empty");

  const card = hangar.locator(`.hangar-card[data-module="${stockModule}"]`);
  await expect(card).toBeEnabled();
  await card.click();
  await expect(card).toHaveClass(/\bfitted\b/);
  await expect(slot).toHaveAttribute("data-module", stockModule);
  await expect(slotLabel).not.toHaveText("Empty");

  await wholeShip.click();
  await expect(wholeShip).toBeHidden();

  // …and that WAS the save (owner 2026-08-22): a pilot has one loadout per hull
  // and fitting a module writes it, so there is nothing to name and no save
  // button to press. The proof it landed is a clean screen — a rejected write is
  // the one thing that would put an error line here.
  await expect(hangar.locator(".hangar-error")).toHaveCount(0);

  // Only hardpoints carry something to press, so theirs is the count the match is
  // held to; the internal bay is always-on (2026-07-31).
  const hangarWeaponSlots = await weaponTiles.count();
  expect(hangarWeaponSlots).toBeGreaterThan(0);
  await expect(internalTiles).toHaveCount(6); // five core internals + the auxiliary bay (2026-08-04 expansion)

  // Under the ship is what the fit is worth, and a stock fit never asks for more
  // power than there is.
  await expect(stage.locator(".hangar-spec")).not.toHaveCount(0);
  await expect(stage.locator(".hangar-over")).toHaveCount(0);

  // ------------------------------------------------------- 4. back to lobby
  await hangar.locator(".hangar-close").click();
  await expect(lobby).toBeVisible();

  // ------------------------------------------------- 5. start a practice match
  // The menu opens on CATEGORIES since 2026-08-21: a mode lives one tap deeper,
  // inside its group's drawer. Both are found by data hook rather than by
  // accessible name, which folds in each button's blurb.
  const launch = page.locator(".sa-match-loading");
  const play = async (category: string, gamemode: string): Promise<void> => {
    await lobby.locator(`.sa-menu-category[data-lobby-action="${category}"]`).click();
    await lobby.locator(`.sa-menu-card[data-gamemode="${gamemode}"]`).click();
    await expect(lobby).toBeHidden();
    // Launching leads with the player search (2026-08-14): a count-UP clock and
    // both team rosters, while the arena loads behind the card. The match itself
    // starts when the room stops waiting — here, when the server's backfill seats
    // the bots — so the HUD is only expected after this screen goes away.
    //
    // Attached, not visible: a local server can seat the bots and dismiss the
    // card before this assert runs. The card survives hide() (display:none),
    // showSearching ticks the count-up once synchronously, and both team
    // columns are painted from the first frame — so the checks below hold
    // whether or not the card was caught mid-flight.
    await expect(launch).toBeAttached();
    await expect(launch.locator(".sa-match-loading-elapsed")).toHaveText(/^\d+:\d\d$/);
    await expect(launch.locator(".sa-match-loading-team")).toHaveCount(2);
    await expect(launch).toBeHidden({ timeout: 90_000 });
  };
  // The controls are checked in a mode that RESPAWNS. The server runs the match
  // in real time while a headless page draws a few frames a second, so the bots
  // may well shoot this ship down mid-check; here there is another one coming.
  await play("team deathmatch", "gamemode.practice-bots");

  // The loadout left in the Hangar is the one flown (owner 2026-07-31): every gun
  // is behind FIRE, and what is pressed on its own has its own button.
  const fire = page.locator('[data-hud-control="fire"]');
  const moduleButtons = page.locator('.hud-modules [data-hud-control="module"]');
  await expect(fire).toHaveCount(1);
  await expect(moduleButtons).not.toHaveCount(0);
  expect(await moduleButtons.count()).toBeLessThan(hangarWeaponSlots);
  await expect(page.locator(".hud-fps")).toHaveCount(0);

  // The selected mode resolves its authored default arena, rather
  // than the generic fallback (regression: startMatch once resolved the arena
  // before its gamemode).
  expect(
    await page.evaluate(() => (window as unknown as { __debug: { session: { arenaId: string } } }).__debug.session.arenaId),
  ).toBe("arena.ring-nebula");

  // ----------------------------------------------------- 6. work the controls
  // Weapons spawn ONLINE (2026-07-31) and the support modules spawn retracted,
  // so the buttons show both states from the first frame.
  await expect(fire).toHaveClass(/state-active/);

  // What the controls below achieve is recorded from what the SERVER says, not
  // from what the page has drawn: a software-rendered frame can take over ten
  // seconds, in which the bots can shoot a raised shield back down unseen.
  await expect(moduleButtons.and(page.locator(".family-shield"))).toHaveClass(/state-retracted/);
  await page.evaluate(() => {
    const w = window as unknown as { __debug: DebugApi; __seen: Seen };
    const session = w.__debug.session!;
    const seen: Seen = (w.__seen = { shieldUp: 0, shots: 0 });
    const ACTIVE = 2; // a module's `state` on the wire (shared MODULE_STATE_CODE)
    const receive = session.net.onState;
    session.net.onState = (state) => {
      state.players.forEach((player) => {
        if (player.entityId !== session.playerId) return;
        player.modules.forEach((m) => {
          if (m.moduleId.includes("shield") && m.state === ACTIVE) seen.shieldUp++;
        });
      });
      receive?.(state);
    };
    const deliver = session.net.onFireEvent;
    session.net.onFireEvent = (event) => {
      if (event.shooterEntityId === session.playerId) seen.shots++;
      deliver?.(event);
    };
  });

  /**
   * Draw frames until `goal` is reached, the ship is lost, or time runs out.
   * `flying` waits for a ship that takes orders: alive, and off its launch pad.
   * `waiting`, `underWay` and `flatOut` are what those orders say: engines idle, at the
   * three quarters every life starts with, or full ahead with FASTER greyed out.
   */
  const pumpUntil = (
    goal: "flying" | "waiting" | "underWay" | "flatOut" | keyof Seen,
    budgetMs: number,
  ): Promise<"done" | "lost" | "timeout"> =>
    page.evaluate(
      async ({ goal: wanted, budget }) => {
        const w = window as unknown as { __debug: DebugApi; __seen: Seen };
        const until = Date.now() + budget;
        for (;;) {
          const session = w.__debug.session;
          const me = session?.curSnapshot.ships.find((ship) => ship.id === session.playerId);
          const flying = me !== undefined && !me.launchLocked;
          const reached =
            wanted === "flying" ? flying
            : wanted === "waiting" ? flying && me.throttle === 0
            : wanted === "underWay" ? flying && Math.abs(me.throttle - 0.75) < 0.01
            : wanted === "flatOut"
              ? flying &&
                me.throttle > 0.99 &&
                document.querySelector('[data-hud-control="faster"]')?.getAttribute("aria-disabled") === "true"
            : w.__seen[wanted] > 0;
          if (reached) return "done";
          if (wanted !== "flying" && !flying) return "lost";
          // Checked last, so news that came in during a long frame still counts.
          if (Date.now() >= until) return "timeout";
          w.__debug.forceFrame(33);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      },
      { goal, budget: budgetMs },
    );
  /**
   * Work one control until it shows its effect. Dying releases every control on
   * purpose, so an attempt the bots cut short is made again with the next ship.
   * An attempt the ship SURVIVED without the effect is a failure, not a retry.
   */
  const work = async (
    goal: Parameters<typeof pumpUntil>[0],
    press: () => Promise<void>,
    release?: () => Promise<void>,
  ): Promise<void> => {
    let outcome = "lost";
    for (let attempt = 0; attempt < 6 && outcome === "lost"; attempt++) {
      expect(await pumpUntil("flying", 60_000), "never got a ship to fly").toBe("done");
      await press();
      outcome = await pumpUntil(goal, 60_000);
      await release?.();
    }
    expect(outcome, `the control had no effect (${goal})`).toBe("done");
  };

  // Until the pilot has the controls the ship waits. One click on the view takes
  // them, and from there she flies forward by herself, at the speed the pilot sets.
  const canvas = page.locator("#renderCanvas");
  const invite = page.locator(".hud-invite");
  await expect(invite).toBeVisible();
  await work("waiting", async () => {});
  await canvas.click();
  await expect(invite).toBeHidden();
  await work("underWay", async () => {});
  await work("flatOut", () => page.keyboard.press("KeyW"));

  // The key printed on the shield's dial raises it, deploying → active.
  await expect(moduleButtons.first().locator(".key")).toHaveText("1");
  await work("shieldUp", () => page.keyboard.press("Digit1"));

  // A real LMB press must make the SERVER fire this ship's guns. Judged by the
  // shots the room announces, not by hurting a bot: guns fire along the nose
  // with or without a lock, while a hit depends on how the fight is going.
  const pointer = { pointerId: 77, pointerType: "mouse", button: 0 };
  expect(
    await page.evaluate(() => (window as unknown as { __seen: Seen }).__seen.shots),
    "the guns fired before the trigger was pressed",
  ).toBe(0);
  await work(
    "shots",
    () => canvas.dispatchEvent("pointerdown", { ...pointer, buttons: 1 }),
    () => canvas.dispatchEvent("pointerup", { ...pointer, buttons: 0 }),
  );

  // Leaving mid-match is a route of its own: Escape gives the cursor back, then the
  // gear, then Quit.
  await page.keyboard.press("Escape");
  await expect(invite).toBeVisible();
  await page.locator("[data-hud-settings]").click();
  await page.locator("[data-settings-quit]").click();
  await expect(lobby).toBeVisible();

  // ------------------------------------------- 7. see a match through to its end
  // A duel has no respawns, so it is over as soon as either ship is. This one
  // sits still and lets the bot win: what is under test is the ending.
  await play("deathmatch", "gamemode.duel-1v1");
  const pump = await page.evaluate<PumpResult, number>(async (budgetMs) => {
    const { __debug: debug } = window as unknown as { __debug: DebugApi };
    const until = Date.now() + budgetMs;
    let frames = 0;
    let ended = false;
    while (!ended && Date.now() < until && debug.session) {
      debug.forceFrame(33);
      frames++;
      // Yield every frame, or no patch from the server would get in to be drawn.
      await new Promise((resolve) => setTimeout(resolve, 0));
      ended = document.querySelector(".hud-results.visible") !== null;
    }
    const done = debug.session?.curSnapshot;
    return {
      ok: ended,
      reason: debug.session ? "results overlay never became visible" : "the session went away",
      frames,
      phase: done?.phase ?? "unknown",
      simSeconds: done?.elapsed ?? 0,
    };
  }, 180_000);

  expect(
    pump.ok,
    `match never ended: ${pump.reason ?? ""} (frames=${pump.frames}, phase=${pump.phase}, ` +
      `simSeconds=${pump.simSeconds.toFixed(1)})`,
  ).toBe(true);

  // Match presentation flow: a timed outcome banner yields to the MVP hero,
  // then NEXT reveals the full-viewport scoreboard with the exits below it.
  const results = page.locator(".hud-results");
  await expect(results).toHaveClass(/\bvisible\b/);
  // The pump's frames are coarse against the 3s outcome banner, so by the
  // time we look the flow may sit anywhere from banner to MVP-complete — both
  // are legitimate; what matters is that NEXT becomes actionable.
  // The 3 s banner advances on HUD frame dt; headless rAF is too throttled to
  // accumulate it in real time, so pump frames the same way the match did.
  await page.evaluate(async () => {
    const debug = (window as unknown as { __debug: { forceFrame(dtMs?: number): void } }).__debug;
    for (let i = 0; i < 80; i++) {
      debug.forceFrame(50);
      if (i % 10 === 9) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
  await expect(results.locator("[data-results-action='next']")).toBeVisible({ timeout: 5000 });
  await expect(results.locator(".hud-results-outcome-tag")).toHaveAttribute(
    "data-outcome",
    /^(victory|defeat|draw|targets-cleared)$/,
  );
  await results.locator("[data-results-action='next']").click();
  await expect(page.locator(".hud-scoreboard")).toBeVisible();

  // ------------------------------------------------------ 8. back to the lobby
  // The scoreboard carries its own exits below the tables.
  await page.locator(".hud-scoreboard [data-results-action='menu']").click();
  await expect(lobby).toBeVisible();
  await expect(results).toHaveCount(0);

  expect(consoleErrors, `page reported errors:\n${consoleErrors.join("\n")}`).toEqual([]);
});
