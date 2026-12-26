import type { ProjectedPoint } from "./flightHudLayout.js";

/** What a mouse player reads until they have the controls. */
export const INVITE_TEXT = "Click to fly";

/**
 * The marks drawn over the view: a cross where the nose (and so every gun) points, a
 * ring where the pilot's mouse points, a marker where cannon rounds would meet the
 * target, and the invitation to take the controls.
 */
export class FlightMarks {
  private readonly container = document.createElement("div");
  private readonly noseMark = mark("hud-nose");
  private readonly aimMark = mark("hud-aim");
  private readonly leadMark = mark("hud-lead");
  private readonly invitation = mark("hud-invite");

  constructor(root: HTMLElement) {
    this.container.className = "hud-marks";
    this.invitation.textContent = INVITE_TEXT;
    this.container.append(this.leadMark, this.noseMark, this.aimMark, this.invitation);
    root.appendChild(this.container);
  }

  nose(at: ProjectedPoint | null): void {
    move(this.noseMark, at);
  }

  /** A shot landed: say so where the pilot is looking. */
  hit(): void {
    this.noseMark.classList.remove("hit");
    void this.noseMark.offsetWidth; // so that it plays again while the last one still does
    this.noseMark.classList.add("hit");
  }

  aim(at: ProjectedPoint | null): void {
    move(this.aimMark, at);
  }

  /** Where to point the cross so that cannon rounds meet the target; `on` once it is there. */
  lead(at: ProjectedPoint | null, on: boolean): void {
    move(this.leadMark, at);
    if (this.leadMark.classList.contains("on") !== on) this.leadMark.classList.toggle("on", on);
  }

  invite(shown: boolean): void {
    if (this.invitation.hidden === shown) this.invitation.hidden = !shown;
  }

  dispose(): void {
    this.container.remove();
  }
}

function mark(className: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  el.hidden = true;
  return el;
}

function move(el: HTMLElement, at: ProjectedPoint | null): void {
  const shown = at !== null && !at.behind;
  if (el.hidden === shown) el.hidden = !shown;
  // Tenths of a pixel: rounded to whole ones the mark would crawl in steps.
  if (shown) el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
}
