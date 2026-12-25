import { afterEach, describe, expect, it, vi } from "vitest";
import { MissionScreen } from "./MissionScreen.js";

let screen: MissionScreen | null = null;
function mount(defended: string | undefined = "Reactor") {
  const callbacks = { onSkip: vi.fn(), onAgain: vi.fn(), onMenu: vi.fn() };
  screen = new MissionScreen(document.body, defended, callbacks);
  return { screen, callbacks };
}
const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;

afterEach(() => {
  screen?.dispose();
  screen = null;
});

describe("MissionScreen", () => {
  it("clears the pilot's HUD for a shot and gives it back after", () => {
    const { screen, callbacks } = mount();
    screen.showShot("Control", "Yard · 03:13", "Look up.");
    expect(document.body.classList.contains("sa-cinema")).toBe(true);
    expect($(".sa-mission-slate").textContent).toBe("Yard · 03:13");
    expect($(".sa-mission-caption").textContent).toContain("Look up.");
    $("[data-mission-skip]").click();
    expect(callbacks.onSkip).toHaveBeenCalledOnce();
    screen.endShot();
    expect(document.body.classList.contains("sa-cinema")).toBe(false);
  });

  it("says the next line, and sets facts beside the picture until the shot is over", () => {
    const { screen } = mount();
    screen.showShot("", "", "One.");
    screen.showCards([{ atSec: 2, title: "Mars", lines: ["First city 2068", "11 million people"] }]);
    screen.say("Two.");
    expect($(".sa-mission-line").textContent).toBe("Two.");
    expect($(".sa-mission-fact").textContent).toBe("MarsFirst city 206811 million people");
    expect($<HTMLElement>(".sa-mission-fact").style.animationDelay).toBe("2s");
    screen.showShot("", "", "Three.");
    expect(document.querySelector(".sa-mission-fact")).toBeNull();
  });

  it("counts what is left and who is still out there", () => {
    const { screen } = mount();
    screen.updateGauge(0.501, 2, 16);
    expect($(".sa-mission-gauge-text").textContent).toBe("51%");
    expect($(".sa-mission-hostiles").textContent).toBe("2 hostiles");
    screen.updateGauge(0.2, 1, 16);
    expect($(".sa-mission-hostiles").textContent).toBe("1 hostile");
    expect($(".sa-mission-gauge").classList.contains("critical")).toBe(true);
    screen.updateGauge(0, 0, 16);
    expect($(".sa-mission-gauge-text").textContent).toBe("0%");
    expect($(".sa-mission-hostiles").textContent).toBe("");
  });

  it("flashes on a hit, briefly", () => {
    const { screen } = mount();
    screen.alarm();
    screen.updateGauge(1, 0, 16);
    expect($(".sa-mission-gauge").classList.contains("hit")).toBe(true);
    screen.updateGauge(1, 0, 2000);
    expect($(".sa-mission-gauge").classList.contains("hit")).toBe(false);
  });

  it("has no gauge when there is nothing to defend", () => {
    screen = new MissionScreen(document.body, undefined, { onSkip: vi.fn(), onAgain: vi.fn(), onMenu: vi.fn() });
    expect($(".sa-mission-gauge").hidden).toBe(true);
  });

  it.each([
    ["completed", "Fly it again"],
    ["failed", "Try again"],
  ] as const)("ends on a card that says how it went: %s", (outcome, again) => {
    const { screen, callbacks } = mount();
    screen.showResult(outcome, "Station 33", "For tonight.", { kills: 8, seconds: 125.7, integrity: 0.634 });
    const card = $("[data-mission-result]");
    expect(card.dataset["missionResult"]).toBe(outcome);
    expect([...card.querySelectorAll("dd")].map((dd) => dd.textContent)).toEqual(["8", "64%", "2:05"]);
    expect($("[data-mission-again]").textContent).toBe(again);
    expect(document.activeElement).toBe($("[data-mission-again]"));
    $("[data-mission-again]").click();
    $("[data-mission-menu]").click();
    expect(callbacks.onAgain).toHaveBeenCalledOnce();
    expect(callbacks.onMenu).toHaveBeenCalledOnce();
  });

  it("leaves nothing on the page", () => {
    const { screen } = mount();
    screen.showShot("a", "b", "c");
    screen.dispose();
    expect($(".sa-mission")).toBeNull();
    expect(document.body.className).toBe("");
  });
});
