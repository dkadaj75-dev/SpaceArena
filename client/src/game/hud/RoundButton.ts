import { HUD_CONTROL_ATTR } from "../inputGuards.js";
import type { ButtonSpot } from "./flightHudLayout.js";
import { moduleIconSvg } from "./moduleIcons.js";
import { bindTap } from "./tapControl.js";

export type RingKind = "energy" | "reload" | "cooldown";

export interface RoundButtonOptions {
  /** What the control is, for `data-hud-control`. */
  id: string;
  /** Its full name, for a screen reader. */
  name: string;
  /** The word printed in it. */
  caption: string;
  icon: string;
  className?: string;
  /** Called on a tap. A button without it is held down instead, like a pedal. */
  onTap?: () => void;
  /** Called the moment a held button goes down, so that no press is too short to count. */
  onPress?: () => void;
}

/**
 * One round button of the flight HUD. It knows how to be pressed and how to look; what
 * it does and what it shows is decided in {@link import("./FlightButtons.js")}.
 *
 * Every setter remembers what it last wrote, because they are all called every frame.
 */
export class RoundButton {
  readonly el: HTMLDivElement;
  private readonly ring = part("ring");
  private readonly parts = { key: part("key"), rounds: part("rounds"), count: part("cooldown-secs") };
  private readonly flags = new Set<string>();
  private pointer: number | null = null;
  private ringPct = -1;

  constructor(parent: HTMLElement, options: RoundButtonOptions) {
    this.el = document.createElement("div");
    this.el.className = `hud-module-btn ${options.className ?? ""}`.trim();
    this.el.setAttribute(HUD_CONTROL_ATTR, options.id);
    this.el.setAttribute("role", "button");
    this.el.setAttribute("aria-label", options.name);
    const icon = part("icon");
    icon.innerHTML = moduleIconSvg(options.icon);
    const caption = part("slot-type");
    caption.textContent = options.caption;
    this.el.append(this.ring, icon, caption, this.parts.key, this.parts.rounds, this.parts.count);
    parent.appendChild(this.el);

    const { onTap, onPress } = options;
    if (onTap) {
      bindTap(this.el, onTap);
      return;
    }
    this.el.classList.add("trigger");
    this.el.addEventListener("pointerdown", (ev) => {
      if (this.pointer !== null) return;
      this.pointer = ev.pointerId;
      // Keeps the press if the thumb slides off. The release that matters is the
      // document's, see FlightButtons.
      try { this.el.setPointerCapture?.(ev.pointerId); } catch { /* already gone */ }
      ev.preventDefault();
      onPress?.();
    });
  }

  /** Something is pressing it. */
  get held(): boolean {
    return this.pointer !== null;
  }

  /** Let go if `pointerId` is what holds it — the other thumb lifting is not a release. `null` always lets go. */
  release(pointerId: number | null): void {
    if (pointerId === null || pointerId === this.pointer) this.pointer = null;
  }

  place(spot: ButtonSpot): void {
    this.el.style.right = `${spot.xPx - spot.sizePx / 2}px`;
    this.el.style.bottom = `${spot.yPx - spot.sizePx / 2}px`;
    // The box and all its type are sized off this.
    this.el.style.setProperty("--hud-slot-size", `${spot.sizePx}px`);
  }

  flag(name: string, on: boolean): void {
    if (on === this.flags.has(name)) return;
    if (on) this.flags.add(name);
    else this.flags.delete(name);
    this.el.classList.toggle(name, on);
    if (name === "disabled") this.el.setAttribute("aria-disabled", String(on));
  }

  /** How far along the ring is, 0..100. */
  setRing(kind: RingKind | null, pct: number): void {
    this.flag("ring-energy", kind === "energy");
    this.flag("ring-reload", kind === "reload");
    this.flag("ring-cooldown", kind === "cooldown");
    const whole = kind === null ? 0 : Math.max(0, Math.min(100, Math.round(pct)));
    if (whole === this.ringPct) return;
    this.ringPct = whole;
    this.el.style.setProperty("--ring", String(whole));
  }

  setText(name: "key" | "rounds" | "count", text: string): void {
    const el = this.parts[name];
    if (el.textContent !== text) el.textContent = text;
  }

  remove(): void {
    this.el.remove();
  }
}

/** One layer of the button. The name on the button says it all, so none is read out. */
function part(className: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.setAttribute("aria-hidden", "true");
  return el;
}
