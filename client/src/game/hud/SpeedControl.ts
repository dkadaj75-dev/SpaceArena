import type { SpeedControlKind } from "../../core/userSettings.js";
import { HUD_CONTROL_ATTR } from "../inputGuards.js";
import type { SpeedBox } from "./flightHudLayout.js";
import { clamp } from "./flightInput.js";
import { RoundButton } from "./RoundButton.js";
import type { SpeedWay, Throttle } from "./Throttle.js";

/**
 * Where the pilot sets the speed and reads what it is set to.
 *
 * SLOWER and FASTER with the number between them, each grey once there is no further to
 * go; or, by choice, one horizontal slider over the same ground. Either is a view of the
 * same {@link Throttle}, so the keys and the wheel move it too.
 */
export class SpeedControl {
  private readonly slower: RoundButton;
  private readonly faster: RoundButton;
  private readonly box = document.createElement("div");
  private readonly slider = document.createElement("div");
  private readonly readout = document.createElement("span");
  private readonly keys = [0, 1, 2].map(() => document.createElement("span"));
  private pointer: number | null = null;
  private percent = -1;

  constructor(
    private readonly throttle: Throttle,
    makeButton: (options: ConstructorParameters<typeof RoundButton>[1]) => RoundButton,
  ) {
    const press = (way: SpeedWay) => () => throttle.press(way);
    this.slower = makeButton({ id: "slower", name: "Slower", caption: "SLOWER", icon: "slower", onPress: press(-1) });
    this.faster = makeButton({ id: "faster", name: "Faster", caption: "FASTER", icon: "faster", onPress: press(1) });

    this.box.className = "hud-throttle";
    this.box.setAttribute(HUD_CONTROL_ATTR, "speed");
    this.slider.className = "hud-throttle-slider";
    this.slider.setAttribute("role", "slider");
    this.slider.setAttribute("aria-label", "Speed");
    this.slider.setAttribute("aria-valuemin", "0");
    this.slider.setAttribute("aria-valuemax", "100");
    this.slider.addEventListener("pointerdown", this.onDown);
    this.slider.addEventListener("pointermove", this.onMove);
    this.readout.className = "hud-throttle-value";
    this.readout.setAttribute("aria-hidden", "true");
    for (const key of this.keys) key.className = "key";
    this.box.append(this.slider, this.readout, ...this.keys);
    this.setKind("buttons");
  }

  /** Which way its buttons are being held. */
  get held(): SpeedWay {
    return ((this.faster.held ? 1 : 0) - (this.slower.held ? 1 : 0)) as SpeedWay;
  }

  setKind(kind: SpeedControlKind): void {
    const slides = kind === "slider";
    this.release(null);
    this.slider.hidden = !slides;
    this.slower.el.hidden = this.faster.el.hidden = slides;
  }

  /** Into this corner, at this place. `keys` is what does the same, printed under the left end, the middle and the right end. */
  place(corner: HTMLElement, at: SpeedBox, keys: readonly [string, string, string] | null): void {
    const { xPx, yPx, widthPx, heightPx } = at;
    corner.append(this.slower.el, this.box, this.faster.el);
    this.box.style.right = `${xPx - widthPx / 2}px`;
    this.box.style.bottom = `${yPx - heightPx / 2}px`;
    this.box.style.width = `${widthPx}px`;
    this.box.style.height = `${heightPx}px`;
    // Its type is sized off the same height as the buttons'.
    this.box.style.setProperty("--hud-slot-size", `${heightPx}px`);
    const reach = (widthPx - heightPx) / 2;
    this.slower.place({ xPx: xPx + reach, yPx, sizePx: heightPx });
    this.faster.place({ xPx: xPx - reach, yPx, sizePx: heightPx });
    this.keys.forEach((key, i) => {
      key.textContent = keys?.[i] ?? "";
      key.style.left = `${widthPx / 2 + (i - 1) * reach}px`;
    });
  }

  /** Every frame. `way` is what is held, on the buttons or on the keys. */
  update(way: SpeedWay): void {
    this.slower.flag("pressed", way < 0);
    this.faster.flag("pressed", way > 0);
    const { percent } = this.throttle;
    if (percent === this.percent) return;
    this.percent = percent;
    this.slower.flag("disabled", percent <= 0);
    this.faster.flag("disabled", percent >= 100);
    this.readout.textContent = `${percent}%`;
    this.slider.setAttribute("aria-valuenow", String(percent));
    this.box.style.setProperty("--throttle", String(percent));
  }

  /** Let go if `pointerId` is what holds it; `null` always lets go. The speed stays as set. */
  release(pointerId: number | null): void {
    this.slower.release(pointerId);
    this.faster.release(pointerId);
    if (pointerId === null || pointerId === this.pointer) this.pointer = null;
  }

  private readonly onDown = (ev: PointerEvent): void => {
    if (this.pointer !== null) return;
    this.pointer = ev.pointerId;
    try { this.slider.setPointerCapture?.(ev.pointerId); } catch { /* already gone */ }
    ev.preventDefault();
    this.slide(ev);
  };

  private readonly onMove = (ev: PointerEvent): void => {
    if (ev.pointerId === this.pointer) this.slide(ev);
  };

  /** The knob goes where the finger is. It is as wide as half the height, and both ends must be within reach. */
  private slide(ev: PointerEvent): void {
    const { left, width, height } = this.slider.getBoundingClientRect();
    const knob = height / 2;
    this.throttle.set(clamp((ev.clientX - left - knob / 2) / Math.max(1, width - knob), 0, 1));
  }
}
