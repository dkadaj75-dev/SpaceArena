import { expect, test } from "@playwright/test";

/**
 * Not a test — a screenshot rig for the hangar, like hud-shot.spec.ts: the whole ship,
 * a mount up close with a module taken out of it, and a ship this account does not own,
 * at the three shapes the layout has. Run it with --grep @hudshot and HUD_SHOT_DIR set.
 */
for (const [name, viewport] of [
  ["landscape", { width: 1280, height: 720 }],
  ["landscape-phone", { width: 832, height: 384 }],
  ["portrait", { width: 390, height: 844 }],
] as const) {
  test(`hangar ${name} @hudshot`, async ({ page }) => {
    const shot = async (what: string): Promise<void> => {
      await page.waitForTimeout(1500); // the camera settles, the ship slides in
      await page.screenshot({ path: `${process.env["HUD_SHOT_DIR"] ?? "test-results"}/hangar-${name}-${what}.png` });
    };
    await page.setViewportSize(viewport);
    await page.goto("/?login=1");
    await page.locator(".sa-fullscreen-prompt").getByText("Not now", { exact: true }).click();
    await page.locator(".auth-overlay").getByRole("button", { name: "Play as Guest", exact: true }).click();
    await page.locator('.sa-menu-destination[data-lobby-action="hangar"]').click();
    const panel = page.locator(".hangar-panel");
    const stage = page.locator(".hangar-stage");
    await expect(page.locator(".hangar-loading-overlay")).toHaveCount(0, { timeout: 60_000 });
    await shot("whole");

    await panel.locator('.hangar-slot[data-kind="hardpoint"]').first().click();
    await panel.locator(".hangar-remove").click();
    await expect(stage.locator(".hangar-whole")).toBeVisible();
    await shot("mount");

    await stage.locator(".hangar-whole").click();
    const shipName = stage.locator(".hangar-ship-name");
    while ((await panel.locator(".hangar-buy").count()) === 0) {
      const seen = (await shipName.textContent()) ?? "";
      await stage.locator(".hangar-stage-arrow.next").click();
      await expect(shipName).not.toHaveText(seen);
    }
    await shot("not-owned");
  });
}
