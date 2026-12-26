import { offScreenArrowPlacement, type ArrowPlacement, type ProjectedPoint } from "../hud/flightHudLayout.js";
import { formatHudDistance, roundedHudMeters } from "../hud/SpeedReadout.js";
import type { TutorialOutcome } from "../tutorial/TutorialDirector.js";

/** A few facts set beside the picture. */
export interface MissionCard {
  /** Seconds into the shot at which it appears. */
  atSec: number;
  title: string;
  lines: readonly string[];
}

/** What the end card reports. */
export interface MissionScore {
  kills: number;
  /** Seconds the pilot spent flying. */
  seconds: number;
  /** What is left of the thing they flew for, in words. */
  left: string;
}

export interface MissionScreenCallbacks {
  /** Cut the camera shot that is playing. */
  onSkip: () => void;
  onAgain: () => void;
  onMenu: () => void;
  /** Go on to the mission after this one, if there is one. */
  onNext?: () => void;
}

const STYLE_ID = "sa-mission-style";
/** On `document.body` while a shot plays: the HUD belongs to the pilot, not to the camera. */
const CINEMA_CLASS = "sa-cinema";
/** The right edge of the radar, for whatever has to stay clear of it. */
const RADAR_VAR = "--sa-mission-radar";
/** On `document.body` for the whole mission: a story has no score line, kill feed or killing sprees. */
const MISSION_CLASS = "sa-on-mission";
/** Below this share of integrity the gauge turns red. */
const CRITICAL = 0.35;
/**
 * Once the goal is out of the picture, its pointer goes round the pilot's ship, outside the hull gauge: `reach` of the
 * screen's height but no less than `least`, and clear of the edges.
 */
const GOAL_RING = { reach: 0.42, least: 176, sides: 40, ends: 62, text: 20 } as const;
/** How long the gauge flashes after a hit. */
const ALARM_MS = 700;

/** Everything a mission draws over the 3D view: letterbox, subtitles, the defended target's gauge, the end card. */
export class MissionScreen {
  private readonly root = element("div", "sa-mission");
  private readonly veil = element("div", "sa-mission-veil");
  private readonly slate = element("div", "sa-mission-slate");
  private readonly speaker = element("span", "sa-mission-speaker");
  private readonly line = element("span", "sa-mission-line");
  private readonly cards = element("div", "sa-mission-cards");
  private readonly gauge = element("div", "sa-mission-gauge");
  private readonly gaugeFill = element("div", "sa-mission-gauge-fill");
  private readonly gaugeText = element("span", "sa-mission-gauge-text");
  private readonly hostiles = element("span", "sa-mission-hostiles");
  private readonly boss = element("div", "sa-mission-gauge boss");
  private readonly bossName = element("span", "sa-mission-gauge-name");
  private readonly bossFill = element("div", "sa-mission-gauge-fill");
  private readonly goal = element("div", "sa-mission-goal");
  private readonly goalArrow = element("div", "sa-mission-goal-arrow");
  private readonly goalText = element("span", "sa-mission-goal-text");
  private readonly placed: ArrowPlacement = { x: 0, y: 0, rotationRad: 0 };
  private readonly caption: HTMLElement;
  private readonly warning = element("div", "sa-mission-warning");
  private alarmMs = 0;
  private shown = { left: "", hostiles: -1 };

  constructor(parent: HTMLElement, private readonly defended: string | undefined, private readonly callbacks: MissionScreenCallbacks) {
    injectStyle();
    this.root.dataset["mission"] = "";

    this.caption = element("div", "sa-mission-caption");
    this.caption.setAttribute("role", "status");
    this.caption.setAttribute("aria-live", "polite");
    this.caption.append(this.speaker, this.line);

    const skip = button("Skip", "sa-mission-skip", () => callbacks.onSkip());
    skip.dataset["missionSkip"] = "";

    const track = element("div", "sa-mission-gauge-track");
    track.append(this.gaugeFill);
    const head = element("div", "sa-mission-gauge-head");
    head.append(element("span", "sa-mission-gauge-name", defended ?? ""), this.hostiles, this.gaugeText);
    this.gauge.append(head, track);
    this.gauge.hidden = defended === undefined;

    const bossHead = element("div", "sa-mission-gauge-head");
    bossHead.append(this.bossName);
    const bossTrack = element("div", "sa-mission-gauge-track");
    bossTrack.append(this.bossFill);
    this.boss.append(bossHead, bossTrack);
    this.boss.hidden = true;

    this.goal.append(this.goalArrow, element("div", "sa-mission-goal-ring"), this.goalText);
    this.goal.hidden = true;
    this.warning.setAttribute("role", "alert");
    this.warning.hidden = true;

    this.root.append(
      this.goal,
      this.veil,
      element("div", "sa-mission-bar top"),
      element("div", "sa-mission-bar bottom"),
      this.slate,
      this.cards,
      this.caption,
      skip,
      this.gauge,
      this.boss,
      this.warning,
    );
    parent.append(this.root);
    document.body.classList.add(MISSION_CLASS);
  }

  /** A camera shot begins: `title` on the slate, `text` as a subtitle. */
  showShot(speaker: string, title: string, text: string): void {
    document.body.classList.add(CINEMA_CLASS);
    this.root.dataset["shot"] = "";
    this.speaker.textContent = speaker;
    this.slate.textContent = title;
    this.cards.replaceChildren();
    replay(this.slate);
    this.say(text);
  }

  /** The shot that is playing cannot be skipped: the ship is already leaving. */
  lockSkip(): void {
    this.root.dataset["shot"] = "last";
  }

  /** The next subtitle of the same shot. */
  say(text: string): void {
    this.line.textContent = text;
    replay(this.caption);
  }

  /** Facts for the shot that has just begun. They stay until the next one. */
  showCards(cards: readonly MissionCard[]): void {
    this.cards.replaceChildren(...cards.map(({ atSec, title, lines }) => {
      const card = element("div", "sa-mission-fact");
      card.style.animationDelay = `${atSec}s`;
      card.append(element("span", "sa-mission-fact-title", title), ...lines.map((line) => element("span", "sa-mission-fact-line", line)));
      return card;
    }));
  }

  /** The pilot has the ship. */
  endShot(): void {
    document.body.classList.remove(CINEMA_CLASS);
    delete this.root.dataset["shot"];
    this.cards.replaceChildren();
    const radar = document.querySelector(".hud-minimap")?.getBoundingClientRect().right;
    if (radar) document.body.style.setProperty(RADAR_VAR, `${Math.round(radar)}px`);
  }

  /** 0 = clear, 1 = black. */
  setVeil(opacity: number): void {
    this.veil.style.opacity = opacity.toFixed(3);
  }

  /** The defended target took a hit. */
  alarm(): void {
    this.alarmMs = ALARM_MS;
  }

  /** `integrity`: what is left, 0..1. `left` says it in something other than percent. */
  updateGauge(integrity: number, hostiles: number, dtMs: number, left?: string): void {
    this.alarmMs = Math.max(0, this.alarmMs - dtMs);
    this.gauge.classList.toggle("hit", this.alarmMs > 0);
    const percent = Math.ceil(Math.max(0, integrity) * 100);
    const text = left ?? `${percent}%`;
    if (text !== this.shown.left) {
      this.shown.left = text;
      this.gaugeFill.style.transform = `scaleX(${percent / 100})`;
      this.gaugeText.textContent = text;
      this.gauge.classList.toggle("critical", integrity < CRITICAL);
    }
    if (hostiles !== this.shown.hostiles) {
      this.shown.hostiles = hostiles;
      this.hostiles.textContent = hostiles === 0 ? "" : `${hostiles} hostile${hostiles === 1 ? "" : "s"}`;
    }
  }

  /** Tell the pilot something they have to act on now; an empty text takes it away. */
  warn(text: string, tone: "alarm" | "notice"): void {
    this.warning.hidden = text === "";
    if (this.warning.textContent !== text) this.warning.textContent = text;
    this.warning.classList.toggle("alarm", tone === "alarm");
  }

  /** What is left of the big one, 0..1; null while there is none. */
  updateBoss(name: string, hull: number | null): void {
    this.boss.hidden = hull === null;
    if (hull === null) return;
    if (this.bossName.textContent !== name) this.bossName.textContent = name;
    const share = `scaleX(${hull.toFixed(3)})`;
    if (this.bossFill.style.transform !== share) this.bossFill.style.transform = share;
  }

  /** Where the pilot is sent, and how far it is: round the place itself, or at the edge of the picture on the way to it. */
  updateGoal(at: ProjectedPoint | null, distance: number): void {
    this.goal.hidden = at === null;
    if (!at) return;
    const { placed } = this;
    const { innerWidth: width, innerHeight: height } = window;
    const across = Math.min(width / 2 - GOAL_RING.sides, Math.max(GOAL_RING.least, height * GOAL_RING.reach));
    const down = Math.min(across, height / 2 - GOAL_RING.ends);
    const away = offScreenArrowPlacement(at, { width, height }, {
      safeMarginPx: GOAL_RING.sides,
      insetXPx: width / 2 - across,
      insetYPx: height / 2 - down,
      ringRadiusPx: null,
      ringOffsetYPx: 0,
    }, placed);
    this.goal.classList.toggle("away", away);
    const { x, y } = away ? placed : at;
    this.goal.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    if (away) this.goalArrow.style.transform = `rotate(${placed.rotationRad.toFixed(3)}rad)`;
    // Behind the arrow, on the side of the ship.
    this.goalText.style.translate = away
      ? `${(-GOAL_RING.text * Math.cos(placed.rotationRad)).toFixed(1)}px ${(-GOAL_RING.text * Math.sin(placed.rotationRad)).toFixed(1)}px`
      : "";
    const text = formatHudDistance(roundedHudMeters(distance));
    if (this.goalText.textContent !== text) this.goalText.textContent = text;
  }

  /** The end card. It stays until one of its buttons is pressed. */
  showResult(outcome: TutorialOutcome, heading: string, text: string, score: MissionScore): void {
    const card = element("div", "sa-mission-card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", heading);
    card.dataset["missionResult"] = outcome;
    const stats = element("dl", "sa-mission-stats");
    const minutes = Math.floor(score.seconds / 60);
    const seconds = Math.floor(score.seconds % 60).toString().padStart(2, "0");
    for (const [name, value] of [
      ["Hostiles down", String(score.kills)],
      ...(this.defended ? [[this.defended, score.left]] : []),
      ["Time in flight", `${minutes}:${seconds}`],
    ] as [string, string][]) {
      stats.append(element("dt", "", name), element("dd", "", value));
    }
    const { onNext } = this.callbacks;
    const on = outcome !== "failed" && onNext ? button("Next mission", "sa-button sa-button--primary", onNext) : null;
    if (on) on.dataset["missionNext"] = "";
    const again = button(outcome === "failed" ? "Try again" : "Fly it again", on ? "sa-button" : "sa-button sa-button--primary", () =>
      this.callbacks.onAgain());
    again.dataset["missionAgain"] = "";
    const menu = button("Main menu", "sa-button", () => this.callbacks.onMenu());
    menu.dataset["missionMenu"] = "";
    const actions = element("div", "sa-mission-actions");
    if (on) actions.append(on);
    actions.append(again, menu);
    card.append(element("h2", "sa-mission-heading", heading), element("p", "sa-mission-verdict", text), stats, actions);
    this.root.append(card);
    this.root.dataset["result"] = "";
    document.body.classList.add(CINEMA_CLASS);
    (on ?? again).focus({ preventScroll: true });
  }

  dispose(): void {
    document.body.classList.remove(CINEMA_CLASS, MISSION_CLASS);
    document.body.style.removeProperty(RADAR_VAR);
    this.root.remove();
  }
}

function element(tag: string, className: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = label;
  el.addEventListener("click", onClick);
  return el;
}

/** Restart an element's entry animation. */
function replay(el: HTMLElement): void {
  el.classList.remove("enter");
  void el.offsetWidth;
  el.classList.add("enter");
}

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

const CSS = `
/* Over the HUD (10), under the coach mark (25) and the settings sheet (40). */
.sa-mission {
  --bar: clamp(44px, 11vh, 120px);
  position: fixed;
  inset: 0;
  z-index: 24;
  /* Not "hidden", which can still be scrolled: focusing Skip pulled the parked lower bar into view. */
  overflow: clip;
  pointer-events: none;
  color: var(--sa-white);
  font: var(--sa-type-body);
}
body.sa-cinema #hud { visibility: hidden !important; }
body.sa-on-mission :is(.hud-match-status, .hud-scoreboard-btn, .hud-kill-announce, .hud-kill-feed) { display: none !important; }
/* Warnings go under the gauges, one row further down while the big ship has its own. */
body.sa-on-mission .hud-notifications { top: calc(env(safe-area-inset-top, 0px) + 46px); }
body.sa-on-mission:has(.sa-mission-gauge.boss:not([hidden])) .hud-notifications { top: calc(env(safe-area-inset-top, 0px) + 84px); }
/* The coach card sits beside the radar, which these missions keep pointing at, and below the gauges. */
@media (min-height: 501px) {
  body.sa-on-mission .sa-tutorial[data-stage="flight"] .sa-tutorial-card {
    --beside: calc(var(--sa-mission-radar, 140px) + 12px);
    left: var(--beside);
    top: calc(env(safe-area-inset-top, 0px) + 84px);
    width: min(320px, calc(100vw - var(--beside) - 12px));
  }
}
/* A small screen cannot spare the room for long: the words fold away once read, the title stays. */
@media (max-width: 600px), (max-height: 500px) {
  body.sa-on-mission .sa-tutorial-card.enter :is(.sa-tutorial-text, .sa-tutorial-hint) {
    overflow: hidden;
    animation: sa-mission-fold 400ms ease-in 8s both;
  }
}
@keyframes sa-mission-fold { from { max-height: 120px; } to { max-height: 0; margin-top: 0; opacity: 0; } }
.sa-mission-veil { position: absolute; inset: 0; background: #000; opacity: 0; }
.sa-mission-bar {
  position: absolute;
  left: 0;
  right: 0;
  height: var(--bar);
  background: #000;
  transition: transform 700ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.sa-mission-bar.top { top: 0; transform: translateY(-101%); }
.sa-mission-bar.bottom { bottom: 0; transform: translateY(101%); }
.sa-mission[data-shot] .sa-mission-bar { transform: none; }
/* Something dark for white words to stand on, whatever the picture has there. */
.sa-mission-bar.bottom::before {
  content: "";
  position: absolute;
  inset: auto 0 100%;
  height: clamp(90px, 24vh, 240px);
  background: linear-gradient(to top, color-mix(in srgb, #000 62%, transparent), color-mix(in srgb, #000 34%, transparent) 45%, transparent);
}
.sa-mission-slate, .sa-mission-caption, .sa-mission-skip, .sa-mission-cards { visibility: hidden; }
.sa-mission[data-shot] :is(.sa-mission-slate, .sa-mission-caption, .sa-mission-skip, .sa-mission-cards) { visibility: visible; }
.sa-mission[data-shot="last"] .sa-mission-skip { visibility: hidden; }
.sa-mission[data-result] :is(.sa-mission-slate, .sa-mission-caption, .sa-mission-skip, .sa-mission-gauge, .sa-mission-cards) { visibility: hidden; }
/* Down the left side, over the dark half of the picture. */
.sa-mission-cards {
  position: absolute;
  left: max(env(safe-area-inset-left, 0px), clamp(24px, 6vw, 96px));
  top: 50%;
  display: grid;
  gap: clamp(12px, 3.2vh, 30px);
  transform: translateY(-58%);
  text-shadow: 0 1px 3px var(--sa-n-900), 0 0 14px var(--sa-n-900);
}
.sa-mission-fact {
  display: grid;
  gap: 2px;
  padding-left: 14px;
  border-left: 1px solid color-mix(in srgb, var(--sa-white) 45%, transparent);
  animation: sa-mission-fact 1400ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
}
@keyframes sa-mission-fact { from { opacity: 0; transform: translateX(-10px); } }
.sa-mission-fact-title { font-size: clamp(15px, 2.6vh, 24px); font-weight: 600; letter-spacing: 0.24em; text-transform: uppercase; }
.sa-mission-fact-line { font: var(--sa-type-caption); letter-spacing: 0.08em; opacity: 0.8; font-variant-numeric: tabular-nums; }
/* A tall screen has room above the subtitle, and none beside the Moon. */
@media (max-aspect-ratio: 1/1) {
  .sa-mission-cards { top: calc(var(--bar) + 56px); transform: none; }
}
@media (prefers-reduced-motion: reduce) { @keyframes sa-mission-fact { from { opacity: 0; } } }
.sa-mission-slate {
  position: absolute;
  left: max(env(safe-area-inset-left, 0px), 24px);
  top: calc(var(--bar) + 18px);
  font: var(--sa-type-caption);
  letter-spacing: 0.28em;
  text-transform: uppercase;
  text-shadow: 0 1px 3px var(--sa-n-900);
  opacity: 0.8;
}
/* Sits on the picture's lower edge, where a subtitle is looked for. */
.sa-mission-caption {
  position: absolute;
  left: 50%;
  bottom: calc(var(--bar) + 20px);
  width: min(max(680px, 60vw), calc(100vw - 48px));
  transform: translateX(-50%);
  text-align: center;
  text-wrap: balance;
  text-shadow: 0 1px 3px var(--sa-n-900), 0 0 14px var(--sa-n-900);
}
.sa-mission-speaker {
  display: block;
  margin-bottom: 4px;
  font: var(--sa-type-caption);
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--sa-blue-400);
}
.sa-mission-speaker:empty { display: none; }
.sa-mission-line { font-size: clamp(16px, 2.7vh, 28px); line-height: 1.4; }
.sa-mission-caption.enter, .sa-mission-slate.enter { animation: sa-mission-in 900ms ease-out both; }
@keyframes sa-mission-in { from { opacity: 0; } }
.sa-mission-skip {
  position: absolute;
  right: max(env(safe-area-inset-right, 0px), 16px);
  bottom: calc((var(--bar) - 40px) / 2);
  min-height: 40px;
  padding: 0 14px;
  border: none;
  background: none;
  font: var(--sa-type-caption);
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--sa-white);
  opacity: 0.65;
  cursor: pointer;
  pointer-events: auto;
}
.sa-mission-skip:hover, .sa-mission-skip:focus-visible { opacity: 1; }
.sa-mission-gauge {
  position: absolute;
  left: 50%;
  top: calc(env(safe-area-inset-top, 0px) + 14px);
  width: min(320px, 46vw);
  transform: translateX(-50%);
  font: var(--sa-type-caption);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  text-align: center;
  text-shadow: 0 1px 3px var(--sa-n-900);
}
.sa-mission[data-shot] .sa-mission-gauge { visibility: hidden; }
.sa-mission-gauge-head { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 5px; white-space: nowrap; }
.sa-mission-gauge-text { font-variant-numeric: tabular-nums; }
.sa-mission-gauge-track {
  height: 5px;
  background: color-mix(in srgb, var(--sa-n-800) 80%, transparent);
  border-radius: var(--sa-radius-small);
  overflow: hidden;
}
.sa-mission-gauge-fill { height: 100%; background: var(--sa-blue-500); transform-origin: left; transition: transform 200ms linear; }
.sa-mission-gauge.hit .sa-mission-gauge-fill, .sa-mission-gauge.critical .sa-mission-gauge-fill { background: var(--sa-red-500); }
.sa-mission-gauge.hit .sa-mission-gauge-head, .sa-mission-gauge.critical .sa-mission-gauge-text { color: var(--sa-red-500); }
.sa-mission-hostiles { color: var(--sa-red-500); }
.sa-mission-gauge.boss { top: calc(env(safe-area-inset-top, 0px) + 50px); width: min(440px, 56vw); }
.sa-mission-gauge.boss .sa-mission-gauge-head { justify-content: center; letter-spacing: 0.3em; }
.sa-mission-gauge.boss .sa-mission-gauge-fill { background: var(--sa-red-500); transform-origin: center; }
.sa-mission-gauge[hidden] { display: none; }
@media (max-width: 600px) {
  .sa-mission-gauge.boss { left: calc(var(--sa-mission-radar, 140px) + 12px); right: 12px; width: auto; transform: none; }
}
/* Daylight behind the gauges and the radar: something dark for them to be read on. */
.sa-mission:not([data-shot], [data-result])::before {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: clamp(80px, 20vh, 150px);
  background: linear-gradient(color-mix(in srgb, #000 52%, transparent), color-mix(in srgb, #000 30%, transparent) 45%, transparent);
}
body.sa-on-mission .hud-minimap canvas {
  background: radial-gradient(closest-side, color-mix(in srgb, #000 62%, transparent), color-mix(in srgb, #000 42%, transparent) 60%, transparent);
}
/* Gold, where everything else out there is red or blue: a place to go, not a thing that is there. */
.sa-mission-goal { position: absolute; left: 0; top: 0; color: var(--hud-gold, #FFC83D); }
.sa-mission-goal[hidden], .sa-mission:is([data-shot], [data-result]) .sa-mission-goal { display: none; }
.sa-mission-goal-ring, .sa-mission-goal-arrow { position: absolute; left: -23px; top: -23px; width: 46px; height: 46px; box-sizing: border-box; }
.sa-mission-goal-ring { border: 2px solid currentColor; border-radius: 50%; opacity: 0.85; mask: repeating-conic-gradient(from 20deg, #000 0 50deg, transparent 0 90deg); }
.sa-mission-goal-arrow { display: none; }
.sa-mission-goal-arrow::before { content: ""; position: absolute; left: 24px; top: 13px; width: 16px; height: 20px; background: currentColor; clip-path: polygon(0 0, 100% 50%, 0 100%, 28% 50%); }
.sa-mission-goal.away .sa-mission-goal-ring { display: none; }
.sa-mission-goal.away .sa-mission-goal-arrow { display: block; }
.sa-mission-goal-text {
  position: absolute;
  top: 27px;
  transform: translateX(-50%);
  white-space: nowrap;
  font: var(--sa-type-caption);
  font-variant-numeric: tabular-nums;
  text-shadow: 0 1px 3px var(--sa-n-900);
}
.sa-mission-goal.away .sa-mission-goal-text { top: -0.7em; }
.sa-mission-warning {
  position: absolute;
  left: 50%;
  top: calc(env(safe-area-inset-top, 0px) + max(126px, 25vh));
  max-width: calc(100vw - 32px);
  box-sizing: border-box;
  padding: 8px 16px;
  transform: translateX(-50%);
  text-align: center;
  font: var(--sa-type-h3);
  background: color-mix(in srgb, var(--sa-n-900) 72%, transparent);
  border-radius: var(--sa-radius-small);
  font-variant-numeric: tabular-nums;
}
.sa-mission-warning[hidden] { display: none; }
.sa-mission-warning.alarm {
  background: color-mix(in srgb, var(--sa-red-500) 38%, color-mix(in srgb, var(--sa-n-900) 80%, transparent));
  animation: sa-mission-alarm 700ms ease-in-out infinite alternate;
}
@keyframes sa-mission-alarm { from { opacity: 0.72; } to { opacity: 1; } }
@media (max-height: 500px) { .sa-mission-warning { top: calc(env(safe-area-inset-top, 0px) + 88px); font: var(--sa-type-body); } }
.sa-mission-card {
  position: absolute;
  left: 50%;
  top: 50%;
  width: min(420px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  box-sizing: border-box;
  overflow: auto;
  padding: 24px 28px;
  transform: translate(-50%, -50%);
  background: color-mix(in srgb, var(--sa-n-900) 88%, transparent);
  border: var(--sa-line-hairline) solid color-mix(in srgb, var(--sa-blue-500) 45%, transparent);
  border-radius: var(--sa-radius-medium);
  pointer-events: auto;
  animation: sa-mission-in 700ms ease-out both;
}
/* The field takes a moment to go down, and the player should see it. */
.sa-mission-card[data-mission-result="failed"] {
  border-color: color-mix(in srgb, var(--sa-red-500) 60%, transparent);
  animation-delay: 1800ms;
}
.sa-mission-heading { margin: 0; font: var(--sa-type-h2); letter-spacing: 0.12em; text-transform: uppercase; }
.sa-mission-verdict { margin: 8px 0 18px; line-height: 1.45; opacity: 0.85; }
.sa-mission-stats { display: grid; grid-template-columns: 1fr auto; gap: 8px 16px; margin: 0 0 22px; }
.sa-mission-stats dt { opacity: 0.7; }
.sa-mission-stats dd { margin: 0; font: var(--sa-type-data); text-align: right; font-variant-numeric: tabular-nums; }
.sa-mission-actions { display: flex; flex-wrap: wrap; gap: 12px; }
.sa-mission-actions > * { flex: 1; min-height: 44px; }
.sa-mission-actions > [data-mission-next] { flex-basis: 100%; }
`;
