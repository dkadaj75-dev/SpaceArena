const STYLE_ID = "hangar-style";

export function injectHangarStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = HANGAR_CSS;
  document.head.appendChild(style);
}

/*
 * The ship's window has no background of its own: the 3D scene shows through it,
 * and a colour there would hide the ship. The panel is the solid half. How wide
 * it is comes from `hangarSplit` as --hg-size, because the camera has to agree
 * with it to the pixel.
 *
 * `.small` is a phone (either way up): same screen, tighter, with nothing under
 * 44px that has to be hit with a thumb.
 */
const HANGAR_CSS = `
.hangar-overlay {
  position: fixed; inset: 0; z-index: 15;
  display: flex;
  pointer-events: none;
  user-select: none; -webkit-user-select: none;
  color: var(--hg-text);
  font-family: 'Titillium Web', 'Rajdhani', system-ui, sans-serif;
  font-size: 14px; line-height: 1.25;
  -webkit-font-smoothing: antialiased;

  --hg-mono: 'IBM Plex Mono', ui-monospace, Consolas, monospace;
  --hg-bg: #070c16;
  --hg-tile: #0c1728;
  --hg-tile-hi: #12233f;
  --hg-chosen: #17366b;
  --hg-line: #1b2d48;
  --hg-line-hi: #35537f;
  --hg-accent: #5b97ff;
  --hg-text: #e6eefb;
  --hg-soft: #a9bddb;
  --hg-muted: #7e95b7;
  --hg-good: #3fdc92;
  --hg-bad: #ff8a75;
  --hg-warn: #ffb454;
  --hg-cut: polygon(0 0, 100% 0, 100% calc(100% - 9px), calc(100% - 9px) 100%, 0 100%);
  --hg-gap: 8px;
  --hg-pad: 16px;
}
.hangar-overlay.stacked { flex-direction: column; }
.hangar-overlay.small { font-size: 12px; --hg-gap: 6px; --hg-pad: 10px; }
.hangar-overlay *, .hangar-overlay *::before, .hangar-overlay *::after { box-sizing: border-box; }
.hangar-overlay [hidden] { display: none !important; }
.hangar-overlay button {
  margin: 0; padding: 0; border: 0; background: none;
  color: inherit; font: inherit; text-align: inherit;
  cursor: pointer; pointer-events: auto; touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.hangar-overlay button:disabled { cursor: default; }
.hangar-overlay button:focus-visible { outline: 2px solid var(--hg-accent); outline-offset: 2px; }

.hangar-btn {
  min-height: 40px;
  font-weight: 700; letter-spacing: .04em; white-space: nowrap;
}
.hangar-overlay .hangar-btn {
  padding: 8px 16px;
  color: var(--hg-text); background: var(--hg-tile-hi);
  border: 1px solid var(--hg-line-hi); clip-path: var(--hg-cut);
}
.hangar-overlay .hangar-btn.primary { color: #041022; background: var(--hg-accent); border-color: var(--hg-accent); }
.hangar-overlay .hangar-btn:hover:not(:disabled) { filter: brightness(1.15); }
.hangar-overlay .hangar-btn:disabled { opacity: .45; }

/* ---- over the ship ---- */
.hangar-stage { position: relative; flex: 1 1 0; min-width: 0; min-height: 0; overflow: hidden; }
.hangar-stage::before, .hangar-stage::after { content: ""; position: absolute; left: 0; right: 0; }
.hangar-stage::before { top: 0; height: 96px; background: linear-gradient(rgba(4, 8, 16, .72), transparent); }
.hangar-stage::after { bottom: 0; height: 168px; background: linear-gradient(transparent, rgba(4, 8, 16, .88)); }
.small .hangar-stage::before { height: 64px; }
.small .hangar-stage::after { height: 104px; }
.hangar-stage > * { z-index: 1; }

/* The ship on show, between the two ways to another one. The name keeps its width, so the arrows stay under the finger. */
.hangar-switch { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); left: calc(env(safe-area-inset-left, 0px) + 14px); display: flex; align-items: center; }
.hangar-ship { display: flex; flex-direction: column; align-items: center; width: 208px; }
.hangar-ship-name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 26px; line-height: 1; letter-spacing: .08em; }
.hangar-ship-class { margin-top: 4px; font-family: var(--hg-mono); font-size: 11px; letter-spacing: .14em; color: var(--hg-soft); }
.hangar-ship-dots { display: flex; gap: 5px; margin-top: 7px; }
.hangar-ship-dots i { width: 18px; height: 3px; background: rgba(169, 189, 219, .35); }
.hangar-ship-dots i.active { background: var(--hg-accent); }
.small .hangar-switch { top: calc(env(safe-area-inset-top, 0px) + 6px); left: calc(env(safe-area-inset-left, 0px) + 8px); }
.small .hangar-ship { width: 142px; }
.small .hangar-ship-name { font-size: 18px; }
.small .hangar-ship-class { margin-top: 1px; font-size: 10px; }
.small .hangar-ship-dots { margin-top: 4px; }
.small .hangar-ship-dots i { width: 14px; }

.hangar-overlay .hangar-stage-arrow {
  width: 44px; height: 44px;
  color: var(--hg-text); background: rgba(9, 17, 32, .72); border: 1px solid var(--hg-line-hi);
  font-size: 24px; line-height: 1; text-align: center;
}
.hangar-overlay .hangar-stage-arrow:hover:not(:disabled) { background: var(--hg-chosen); }
.hangar-stage-arrow:disabled { opacity: .35; }

.hangar-stage-action {
  position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); right: 12px;
  display: flex; align-items: center; gap: 10px;
}
.hangar-badge { padding: 6px 10px; font-family: var(--hg-mono); font-size: 11px; letter-spacing: .08em; background: rgba(6, 12, 24, .8); border: 1px solid var(--hg-line-hi); }
.hangar-badge.main { color: #a9c9ff; border-color: var(--hg-accent); }
.small .hangar-badge { padding: 4px 7px; font-size: 10px; }

.hangar-overlay .hangar-whole {
  position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); left: calc(env(safe-area-inset-left, 0px) + 14px); min-height: 44px; padding: 8px 18px 8px 14px;
  color: var(--hg-text); background: rgba(9, 17, 32, .78); border: 1px solid var(--hg-line-hi); font-weight: 600;
  visibility: hidden; opacity: 0; transition: opacity .2s;
}
.close-up .hangar-whole { visibility: visible; opacity: 1; }
.close-up .hangar-switch { visibility: hidden; }
.small .hangar-whole { top: calc(env(safe-area-inset-top, 0px) + 6px); left: calc(env(safe-area-inset-left, 0px) + 8px); }

/* A marker sits on its hardpoint: --reach and --lean draw the line to a label that may have had to make room (--drop). */
.hangar-marks { position: absolute; inset: 0; overflow: hidden; }
.hangar-overlay .hangar-mark { position: absolute; top: -22px; left: -22px; width: 44px; height: 44px; will-change: transform; }
.hangar-mark-ring {
  position: absolute; inset: 16px; border-radius: 50%;
  border: 2px solid var(--hg-soft); background: rgba(6, 12, 24, .7);
  box-shadow: 0 0 0 1px rgba(4, 8, 16, .7);
}
.hangar-mark.filled .hangar-mark-ring { background: var(--hg-soft); }
.hangar-mark-line {
  position: absolute; top: 50%; left: 50%; width: var(--reach, 30px); height: 1px;
  background: linear-gradient(90deg, transparent 6px, var(--hg-soft) 6px);
  transform-origin: 0 50%; transform: rotate(var(--lean, 0rad));
}
.hangar-mark.left .hangar-mark-line { transform: rotate(calc(180deg + var(--lean, 0rad))); }
.hangar-mark-tag {
  position: absolute; top: calc(22px + var(--drop, 0px)); left: 52px;
  display: flex; flex-direction: column; padding: 4px 9px;
  white-space: nowrap; background: rgba(6, 12, 24, .82); border-left: 2px solid var(--hg-soft);
  transform: translateY(-50%);
}
.hangar-mark.left .hangar-mark-tag { left: auto; right: 52px; text-align: right; border-left: 0; border-right: 2px solid var(--hg-soft); }
.hangar-mark-tag em { font-style: normal; font-size: 11px; line-height: 1.15; color: var(--hg-muted); }
.hangar-mark-tag b { font-size: 13px; line-height: 1.2; font-weight: 600; }
.small .hangar-mark-tag { padding: 3px 7px; }
.small .hangar-mark-tag em { font-size: 10px; }
.small .hangar-mark-tag b { font-size: 11px; }
.stacked .hangar-mark-tag b { display: none; }
.stacked .hangar-mark-tag em { font-size: 12px; color: var(--hg-text); }
.hangar-mark.open .hangar-mark-ring { border-color: var(--hg-accent); box-shadow: 0 0 0 1px rgba(4, 8, 16, .7), 0 0 14px 2px rgba(91, 151, 255, .75); }
.hangar-mark.open.filled .hangar-mark-ring { background: var(--hg-accent); }
.hangar-mark.open .hangar-mark-tag { border-color: var(--hg-accent); background: rgba(18, 42, 84, .9); }
.hangar-mark.open .hangar-mark-line { background: linear-gradient(90deg, transparent 6px, var(--hg-accent) 6px); }
.hangar-mark:hover .hangar-mark-ring { border-color: #fff; }
.close-up .hangar-marks { visibility: hidden; }

.hangar-readout {
  position: absolute; left: calc(env(safe-area-inset-left, 0px) + 14px); right: 14px; bottom: calc(env(safe-area-inset-bottom, 0px) + 12px);
  display: flex; flex-direction: column; gap: 10px;
}
.hangar-detail { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-height: 26px; }
.hangar-detail strong { margin-right: 6px; font-size: 16px; }
.hangar-chip { display: flex; gap: 6px; padding: 3px 8px; background: rgba(6, 12, 24, .78); border: 1px solid var(--hg-line); font-family: var(--hg-mono); font-size: 11px; }
.hangar-chip em { font-style: normal; color: var(--hg-muted); }
.hangar-chip b { font-weight: 500; }
.hangar-over { padding: 3px 8px; color: #2a1200; background: var(--hg-warn); font-weight: 700; font-size: 12px; }
.hangar-specs { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; }
.hangar-spec { padding: 7px 10px 8px; background: rgba(8, 15, 28, .84); border: 1px solid var(--hg-line); }
.hangar-spec-label { font-size: 11px; font-weight: 600; letter-spacing: .1em; color: var(--hg-muted); }
.hangar-spec-read { display: flex; flex-wrap: wrap; gap: 0 7px; font-family: var(--hg-mono); font-size: 16px; font-weight: 500; }
.hangar-spec-after { color: var(--hg-soft); }
.hangar-spec-after::before { content: "→ "; }
/* A phone held upright has no room for both: the new figure, in the colour of the change. */
.stacked .hangar-spec-value:not(:last-child) { display: none; }
.stacked .hangar-spec-after::before { content: none; }
.hangar-spec-after.better { color: var(--hg-good); }
.hangar-spec-after.worse { color: var(--hg-bad); }
.hangar-spec.warn { border-color: var(--hg-warn); }
.hangar-spec.warn .hangar-spec-value, .hangar-spec.warn .hangar-spec-after { color: var(--hg-warn); }
.hangar-spec-bar { display: flex; height: 4px; margin-top: 6px; background: rgba(60, 86, 126, .4); }
.hangar-spec-bar i { height: 100%; background: var(--hg-accent); transition: width .22s ease; }
.hangar-spec-bar i.better { background: var(--hg-good); }
.hangar-spec-bar i.worse { background: var(--hg-bad); }
.hangar-spec-bar i.none { background: #a9c9ff; }
.hangar-spec.warn .hangar-spec-bar i { background: var(--hg-warn); }
/* Power is the one budget of a fit: the same bolt marks what a module costs and what the ship has. */
.hangar-power::before {
  content: ""; display: inline-block; width: .6em; height: .85em; margin-right: .3em; vertical-align: -.06em;
  background: currentColor; clip-path: polygon(60% 0, 0 58%, 42% 58%, 30% 100%, 100% 38%, 56% 38%);
}
.small .hangar-readout { left: calc(env(safe-area-inset-left, 0px) + 10px); right: 10px; bottom: calc(env(safe-area-inset-bottom, 0px) + 8px); gap: 6px; }
.small .hangar-detail { flex-wrap: nowrap; min-height: 20px; overflow: hidden; }
.small .hangar-detail strong { margin-right: 2px; font-size: 12px; white-space: nowrap; }
.small .hangar-chip { flex: 0 0 auto; padding: 2px 5px; gap: 4px; font-size: 10px; }
.small .hangar-over { font-size: 11px; white-space: nowrap; }
.small .hangar-specs { gap: 6px; }
.small .hangar-spec { padding: 4px 7px 6px; }
.small .hangar-spec-label { font-size: 10px; line-height: 1.1; }
.small .hangar-spec-read { font-size: 12px; gap: 0 4px; }
.small .hangar-spec-bar { height: 3px; margin-top: 4px; }
/* Upright on a phone the six share its width, and power reads out two numbers. */
.stacked .hangar-specs { grid-template-columns: repeat(5, minmax(0, 1fr)) minmax(0, 1.5fr); gap: 4px; }
.stacked .hangar-spec { padding: 4px 5px 6px; }

.hangar-preview-loading { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 10px; font-family: var(--hg-mono); font-size: 12px; letter-spacing: .14em; color: var(--hg-soft); }
.hangar-preview-loading::before, .hangar-loading-panel i { content: ""; width: 22px; height: 22px; border: 2px solid var(--hg-accent); border-right-color: transparent; border-radius: 50%; animation: hangar-spin .8s linear infinite; }
@keyframes hangar-spin { to { transform: rotate(360deg); } }
.hangar-loading-overlay { position: absolute; inset: 0; z-index: 40; display: grid; place-items: center; background: #04070e; pointer-events: auto; }
.hangar-loading-panel { display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; }
.hangar-loading-panel strong { font-size: 15px; letter-spacing: .2em; }
.hangar-loading-panel span { color: var(--hg-muted); }

/* ---- the panel ---- */
.hangar-panel {
  position: relative; flex: 0 0 var(--hg-size, 40%);
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  padding: calc(env(safe-area-inset-top, 0px) + 10px) calc(env(safe-area-inset-right, 0px) + var(--hg-pad)) env(safe-area-inset-bottom, 0px) var(--hg-pad);
  background: var(--hg-bg); border-left: 1px solid var(--hg-line);
  pointer-events: auto;
}
.stacked .hangar-panel { border-left: 0; border-top: 1px solid var(--hg-line); padding-top: 6px; }
.hangar-tabs { flex: 0 0 auto; display: flex; align-items: stretch; gap: 4px; margin-bottom: 12px; }
.hangar-overlay .hangar-tab {
  flex: 1 1 0; min-height: 44px; text-align: center; font-size: 15px; font-weight: 600; color: var(--hg-soft);
  border-bottom: 2px solid var(--hg-line);
}
.hangar-overlay .hangar-tab:hover:not(:disabled) { color: var(--hg-text); border-color: var(--hg-line-hi); }
.hangar-overlay .hangar-tab.active { color: var(--hg-text); border-color: var(--hg-accent); }
.hangar-tab:disabled { opacity: .35; }
.hangar-overlay .hangar-close { flex: 0 0 48px; margin-left: 8px; text-align: center; font-size: 17px; color: var(--hg-text); background: var(--hg-tile); border: 1px solid var(--hg-line-hi); }
.hangar-overlay .hangar-close:hover { background: var(--hg-tile-hi); }
.small .hangar-tabs { margin-bottom: 8px; }
.small .hangar-tab { font-size: 13px; }

.hangar-body { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; gap: 12px; transition: opacity .15s; }
.hangar-body[inert] { opacity: .5; }
.small .hangar-body { gap: 8px; }
.hangar-error { flex: 0 0 auto; padding: 8px 10px; color: #ffd8d0; background: rgba(140, 46, 34, .45); border: 1px solid rgba(255, 138, 117, .5); }
.hangar-hint { color: var(--hg-soft); line-height: 1.4; }

.hangar-pic { display: flex; align-items: center; justify-content: center; min-width: 0; }
.hangar-pic img { display: block; width: 100%; height: 100%; object-fit: contain; pointer-events: none; }
.hangar-pic svg { width: 100%; height: 100%; max-width: 30px; max-height: 30px; }
.hangar-pic.symbol { color: var(--hg-soft); font-size: 22px; }

/* Every slot of the ship, always in view: the mounts on the hull as pictures, the systems inside as symbols. */
.hangar-slots { flex: 0 0 auto; display: flex; flex-direction: column; gap: var(--hg-gap); }
.hangar-slot-grid { display: grid; grid-template-columns: repeat(var(--count, 3), minmax(0, 1fr)); gap: var(--hg-gap); }
.hangar-overlay .hangar-slot {
  min-width: 0; display: flex; flex-direction: column; align-items: stretch;
  background: var(--hg-tile); border: 1px solid var(--hg-line); clip-path: var(--hg-cut);
}
.hangar-overlay .hangar-slot:hover { background: var(--hg-tile-hi); }
.hangar-overlay .hangar-slot.open { background: var(--hg-chosen); border-color: var(--hg-accent); }
.hangar-slot-words { display: flex; flex-direction: column; min-width: 0; text-align: center; }
.hangar-slot-words > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hangar-slot[data-kind="hardpoint"] { padding: 6px 8px 8px; }
.hangar-slot[data-kind="hardpoint"] .hangar-pic { height: 74px; }
.hangar-slot[data-kind="hardpoint"] .hangar-slot-place { font-size: 12px; color: var(--hg-muted); }
.hangar-slot[data-kind="hardpoint"].open .hangar-slot-place { color: #a9c9ff; }
.hangar-slot[data-kind="hardpoint"] .hangar-slot-label { font-size: 14px; font-weight: 600; }
.hangar-slot[data-kind="internal"] { padding: 7px 4px 6px; }
.hangar-slot[data-kind="internal"] .hangar-pic { height: 24px; }
.hangar-slot[data-kind="internal"] .hangar-slot-place { margin-top: 3px; font-size: 12px; color: var(--hg-soft); }
.hangar-slot[data-kind="internal"] .hangar-slot-label { display: none; }
.hangar-pips { display: flex; justify-content: center; gap: 2px; margin-top: 5px; }
.hangar-pips i { flex: 0 1 9px; height: 3px; background: rgba(96, 126, 172, .42); }
.hangar-pips i.filled { background: var(--hg-soft); }
.hangar-slot.open .hangar-pips i.filled { background: var(--hg-accent); }
.hangar-slot:not(.filled) .hangar-pic { color: var(--hg-muted); }
/* The hull has no power left for this one: it stays off, and the pilot reads that here rather than in a match. */
.hangar-overlay .hangar-slot.unpowered { position: relative; border-color: var(--hg-warn); }
.hangar-slot.unpowered .hangar-pic { opacity: .4; }
.hangar-slot.unpowered::after {
  content: "NO POWER"; position: absolute; top: 6px; right: 6px; padding: 1px 5px;
  font-family: var(--hg-mono); font-size: 11px; color: #2a1200; background: var(--hg-warn);
}
.small .hangar-slot.unpowered::after { top: 2px; right: 2px; padding: 0 3px; font-size: 9px; }
.hangar-mark.unpowered .hangar-mark-tag { border-color: var(--hg-warn); }
.hangar-mark.unpowered .hangar-mark-tag b { color: var(--hg-warn); }
.hangar-slot.open .hangar-pic.symbol { color: var(--hg-text); }
.small .hangar-slot[data-kind="hardpoint"] { min-height: 48px; padding: 3px 6px; }
.small .hangar-slot[data-kind="hardpoint"] .hangar-pic { height: 38px; }
.small .hangar-slot[data-kind="hardpoint"] .hangar-slot-place { font-size: 10px; }
.small .hangar-slot[data-kind="hardpoint"] .hangar-slot-label { font-size: 11px; }
/* Two tiles have room for words beside the picture. Three do not: the picture and the place say enough. */
.small .hangar-slot-grid:not(.many) .hangar-slot[data-kind="hardpoint"] { flex-direction: row; align-items: center; gap: 6px; }
.small .hangar-slot-grid:not(.many) .hangar-slot[data-kind="hardpoint"] .hangar-pic { flex: 0 0 44px; }
.small .hangar-slot-grid:not(.many) .hangar-slot[data-kind="hardpoint"] .hangar-slot-words { flex: 1 1 0; text-align: left; }
.small .hangar-slot-grid:not(.many) .hangar-slot[data-kind="hardpoint"] .hangar-slot-label { line-height: 1.1; white-space: normal; }
.small .many .hangar-slot[data-kind="hardpoint"] .hangar-slot-place { color: var(--hg-soft); }
.small .many .hangar-slot[data-kind="hardpoint"] .hangar-slot-label { display: none; }
.small .hangar-slot[data-kind="internal"] { min-height: 44px; padding: 5px 2px 4px; }
.small .hangar-slot[data-kind="internal"] .hangar-pic { height: 20px; }
.small .hangar-slot[data-kind="internal"] .hangar-slot-place { margin-top: 2px; font-size: 10px; }
.small .hangar-pips { margin-top: 3px; }

/* What fits the chosen slot. The only part of the screen that scrolls. */
.hangar-list {
  flex: 1 1 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y;
  display: flex; flex-direction: column; gap: var(--hg-gap);
  margin: 0 calc(var(--hg-pad) * -1); padding: 2px var(--hg-pad) 16px;
  scrollbar-width: thin; scrollbar-color: var(--hg-line-hi) transparent;
}
.hangar-list-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 30px; }
.hangar-card-grid + .hangar-list-head { margin-top: 8px; }
.hangar-list-title { font-size: 16px; font-weight: 700; }
.small .hangar-list-title { font-size: 14px; }
.hangar-overlay .hangar-link { min-height: 30px; padding: 2px 4px; color: #9cc2ff; font-weight: 600; }
.hangar-overlay .hangar-link:hover:not(:disabled) { color: #fff; }
.hangar-link:disabled { visibility: hidden; }
.hangar-card-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--hg-gap); }
.hangar-overlay .hangar-card, .hangar-overlay .hangar-skin {
  position: relative; min-width: 0; display: flex; flex-direction: column;
  background: var(--hg-tile); border: 1px solid var(--hg-line); clip-path: var(--hg-cut);
}
.hangar-overlay .hangar-card { padding: 6px 9px 9px; }
.hangar-card .hangar-pic { height: 78px; margin-bottom: 4px; }
.hangar-card .hangar-pic.symbol { height: 52px; }
.hangar-card-name { font-size: 14px; line-height: 1.15; font-weight: 600; text-wrap: balance; }
.hangar-card-stat { display: flex; justify-content: space-between; gap: 6px; margin-top: auto; padding-top: 5px; font-family: var(--hg-mono); font-size: 11px; color: var(--hg-muted); }
.hangar-card-stat span:first-child { color: var(--hg-soft); }
.hangar-card-stat span { white-space: nowrap; }
.hangar-card.heavy .hangar-power { color: var(--hg-warn); }
.hangar-overlay .hangar-card:hover, .hangar-overlay .hangar-card.considering, .hangar-overlay .hangar-skin:hover:not(:disabled) { background: var(--hg-tile-hi); border-color: var(--hg-line-hi); }
.hangar-overlay .hangar-card.fitted, .hangar-overlay .hangar-skin.equipped { background: var(--hg-chosen); border-color: var(--hg-accent); }
.hangar-card.fitted::before {
  content: "✓"; position: absolute; top: 6px; right: 6px; width: 20px; height: 20px;
  color: #041022; background: var(--hg-accent); border-radius: 50%; font-size: 13px; line-height: 20px; font-weight: 700; text-align: center;
}
.hangar-card.locked .hangar-pic { opacity: .5; filter: grayscale(.8); }
.hangar-card.locked .hangar-card-name { color: var(--hg-soft); }
.hangar-card-tag { position: absolute; top: 6px; right: 6px; padding: 2px 6px; font-family: var(--hg-mono); font-size: 11px; color: var(--hg-warn); background: rgba(6, 12, 24, .85); }
.hangar-overlay.small .hangar-card { padding: 4px 6px 6px; }
.small .hangar-card .hangar-pic { height: 50px; margin-bottom: 2px; }
.small .hangar-card .hangar-pic.symbol { height: 34px; }
.small .hangar-card-name { font-size: 11px; }
.small .hangar-card-stat { gap: 2px; padding-top: 3px; font-size: 10px; }
.small .hangar-card-tag { top: 4px; right: 4px; padding: 1px 4px; font-size: 10px; }

.hangar-overlay .hangar-skin { padding: 8px 8px 9px; }
.hangar-skin-swatch { height: 62px; margin-bottom: 7px; background: linear-gradient(118deg, var(--skin-primary) 62%, var(--skin-accent) 62%); }
.hangar-skin-name { font-weight: 600; }
.hangar-skin-state { min-height: 16px; font-family: var(--hg-mono); font-size: 11px; color: var(--hg-warn); }
.hangar-skin.equipped .hangar-skin-state { color: #a9c9ff; }
.small .hangar-skin-swatch { height: 38px; margin-bottom: 4px; }

.hangar-overlay .hangar-buy { align-self: stretch; min-height: 48px; margin-top: 8px; text-align: center; font-size: 16px; }
.hangar-locked-stats { font-family: var(--hg-mono); font-size: 12px; color: var(--hg-soft); }

@media (prefers-reduced-motion: reduce) {
  .hangar-overlay *, .hangar-overlay *::before { transition: none !important; }
}
`;
