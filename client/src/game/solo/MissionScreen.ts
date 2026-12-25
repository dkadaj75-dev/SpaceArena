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
  /** What is left of the thing they defended, 0..1. */
  integrity: number;
}

export interface MissionScreenCallbacks {
  /** Cut the camera shot that is playing. */
  onSkip: () => void;
  onAgain: () => void;
  onMenu: () => void;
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
  private readonly caption: HTMLElement;
  private alarmMs = 0;
  private shown = { percent: -1, hostiles: -1 };

  constructor(parent: HTMLElement, defended: string | undefined, private readonly callbacks: MissionScreenCallbacks) {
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

    this.root.append(
      this.veil,
      element("div", "sa-mission-bar top"),
      element("div", "sa-mission-bar bottom"),
      this.slate,
      this.cards,
      this.caption,
      skip,
      this.gauge,
      this.boss,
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

  updateGauge(integrity: number, hostiles: number, dtMs: number): void {
    this.alarmMs = Math.max(0, this.alarmMs - dtMs);
    this.gauge.classList.toggle("hit", this.alarmMs > 0);
    const percent = Math.ceil(Math.max(0, integrity) * 100);
    if (percent !== this.shown.percent) {
      this.shown.percent = percent;
      this.gaugeFill.style.transform = `scaleX(${percent / 100})`;
      this.gaugeText.textContent = `${percent}%`;
      this.gauge.classList.toggle("critical", integrity < CRITICAL);
    }
    if (hostiles !== this.shown.hostiles) {
      this.shown.hostiles = hostiles;
      this.hostiles.textContent = hostiles === 0 ? "" : `${hostiles} hostile${hostiles === 1 ? "" : "s"}`;
    }
  }

  /** What is left of the big one, 0..1; null while there is none. */
  updateBoss(name: string, hull: number | null): void {
    this.boss.hidden = hull === null;
    if (hull === null) return;
    if (this.bossName.textContent !== name) this.bossName.textContent = name;
    const share = `scaleX(${hull.toFixed(3)})`;
    if (this.bossFill.style.transform !== share) this.bossFill.style.transform = share;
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
      ["Reactor integrity", `${Math.ceil(Math.max(0, score.integrity) * 100)}%`],
      ["Time in flight", `${minutes}:${seconds}`],
    ] as const) {
      stats.append(element("dt", "", name), element("dd", "", value));
    }
    const again = button(outcome === "failed" ? "Try again" : "Fly it again", "sa-button sa-button--primary", () =>
      this.callbacks.onAgain());
    again.dataset["missionAgain"] = "";
    const menu = button("Main menu", "sa-button", () => this.callbacks.onMenu());
    menu.dataset["missionMenu"] = "";
    const actions = element("div", "sa-mission-actions");
    actions.append(again, menu);
    card.append(element("h2", "sa-mission-heading", heading), element("p", "sa-mission-verdict", text), stats, actions);
    this.root.append(card);
    this.root.dataset["result"] = "";
    document.body.classList.add(CINEMA_CLASS);
    again.focus({ preventScroll: true });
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
.sa-mission-actions { display: flex; gap: 12px; }
.sa-mission-actions > * { flex: 1; min-height: 44px; }
`;
