import { startsOnHudControl } from "../inputGuards.js";
import { clamp, steerFromStick } from "./flightInput.js";
import type { FlightHudLayout } from "./flightHudLayout.js";

/** Nearest the stick's middle may come to a screen edge, as a share of its radius: there must be room to push. */
const EDGE_ROOM = 0.7;

/**
 * Steering with a thumb: a stick that appears wherever the thumb lands on the left
 * half of the screen, and waits in the corner between touches so there is something
 * to see. Pushed past its rim it comes along, so turning back is always one radius
 * away. Touches on the right half are for the buttons and never steer.
 */
export class SteerStick {
  turn = 0;
  pitch = 0;

  private readonly base: HTMLDivElement;
  private readonly thumb: HTMLDivElement;
  private layout: FlightHudLayout;
  private pointer: number | null = null;
  private middleX = 0;
  private middleY = 0;
  private enabled = false;
  private sensitivity = 1;
  private inverted = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly surface: HTMLElement,
    layout: FlightHudLayout,
  ) {
    this.base = document.createElement("div");
    this.base.className = "hud-stick";
    this.base.setAttribute("aria-hidden", "true");
    this.thumb = document.createElement("div");
    this.thumb.className = "hud-stick-thumb";
    this.base.appendChild(this.thumb);
    root.appendChild(this.base);
    this.layout = layout;
    this.applyLayout(layout);
    window.addEventListener("pointerdown", this.onDown);
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    window.addEventListener("pointercancel", this.onUp);
    window.addEventListener("blur", this.release);
  }

  get held(): boolean {
    return this.pointer !== null;
  }

  applyLayout(layout: FlightHudLayout): void {
    this.layout = layout;
    this.release();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.release();
  }

  /** Above 1 a small push already turns hard; below 1 the middle is finer. The rim is always all she has. */
  setSensitivity(multiplier: number): void {
    this.sensitivity = multiplier;
  }

  setInverted(inverted: boolean): void {
    this.inverted = inverted;
  }

  /** Let go: the ship flies straight and the stick goes back to its corner. */
  readonly release = (): void => {
    this.pointer = null;
    this.turn = this.pitch = 0;
    this.base.classList.remove("held");
    this.base.style.left = this.base.style.top = "";
    this.thumb.style.transform = "";
  };

  private readonly onDown = (ev: PointerEvent): void => {
    if (!this.enabled || this.pointer !== null || ev.pointerType === "mouse") return;
    const { target } = ev;
    if (!(target instanceof Element) || startsOnHudControl(target)) return;
    if (target !== this.surface && !this.root.contains(target)) return;
    if (ev.clientX > window.innerWidth / 2) return;
    this.pointer = ev.pointerId;
    const room = this.layout.stick.radiusPx * EDGE_ROOM;
    this.middleX = Math.max(room, ev.clientX);
    this.middleY = clamp(ev.clientY, room, window.innerHeight - room);
    this.base.classList.add("held");
    this.push(ev);
  };

  private readonly onMove = (ev: PointerEvent): void => {
    if (ev.pointerId === this.pointer) this.push(ev);
  };

  private readonly onUp = (ev: PointerEvent): void => {
    if (ev.pointerId === this.pointer) this.release();
  };

  private push(ev: PointerEvent): void {
    const { radiusPx, deadzone, expo } = this.layout.stick;
    let dx = ev.clientX - this.middleX;
    let dy = ev.clientY - this.middleY;
    const distance = Math.hypot(dx, dy);
    if (distance > radiusPx) {
      dx *= radiusPx / distance;
      dy *= radiusPx / distance;
      this.middleX = ev.clientX - dx;
      this.middleY = ev.clientY - dy;
    }
    const steer = steerFromStick(dx, dy, radiusPx, deadzone, expo / this.sensitivity, this.inverted);
    this.turn = steer.turn;
    this.pitch = steer.pitchStick;
    this.base.style.left = `${this.middleX}px`;
    this.base.style.top = `${this.middleY}px`;
    this.thumb.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  dispose(): void {
    window.removeEventListener("pointerdown", this.onDown);
    window.removeEventListener("pointermove", this.onMove);
    window.removeEventListener("pointerup", this.onUp);
    window.removeEventListener("pointercancel", this.onUp);
    window.removeEventListener("blur", this.release);
    this.base.remove();
  }
}
