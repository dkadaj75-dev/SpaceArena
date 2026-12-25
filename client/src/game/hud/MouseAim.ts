import { clamp, dot, type Direction } from "./flightInput.js";
import { inputMode } from "./inputMode.js";

/** Where the chase camera is looking, for turning mouse travel into a direction. */
export interface CameraAxes {
  right: Direction;
  up: Direction;
  forward: Direction;
  /** Tangent of half the view's width and height: how far to the side its edges are. */
  tanX: number;
  tanY: number;
}

/** What the mouse does besides pointing. Neither is called by the click that takes the controls. */
export interface MouseActions {
  /** The left button went down. */
  guns(): void;
  /** The wheel turned, in notches. Away from the player counts up. */
  wheel(notches: number): void;
}

/** What one notch of an ordinary wheel reports, in the two units browsers use. */
const NOTCH_PX = 100;
const NOTCH_LINES = 3;
/** How far the aim turns per pixel of mouse travel, before the player's sensitivity. */
const RADIANS_PER_PX = 0.0028;
/** The aim stays inside this share of the view, so its mark is always on screen… */
const REACH_X = 0.8;
const REACH_Y = 0.86;
/** …and never further to the side than 40°, however wide the screen. */
const MAX_SIDE = Math.tan((40 * Math.PI) / 180);
/** Right after Escape, Chrome refuses to capture the mouse again for about this long. */
const RECAPTURE_WAIT_MS = 1500;

/**
 * Steering with the mouse: the player moves a mark, and the ship turns to it.
 *
 * The aim is a direction fixed in the WORLD. Let go of the mouse and the ship comes
 * round to the mark and flies straight; there is nothing to centre and no button to
 * hold. The mark cannot leave the view, so pushing it to the edge keeps her turning.
 *
 * The first click takes the mouse (pointer lock) and Escape gives it back. A browser
 * that will not lock it still flies: the ship then follows the cursor.
 */
export class MouseAim {
  /** Unit direction the pilot wants the nose on. */
  readonly aim: Direction = { x: 1, y: 0, z: 0 };

  private enabled = false;
  private captured = false;
  private following = false;
  /** Buttons held (`PointerEvent.buttons`), for a press that began on the view. */
  private buttons = 0;
  private pressing = false;
  /** That press is the one that took the controls, so it is not a shot. */
  private taking = false;
  private travelX = 0;
  private travelY = 0;
  private cursorX = 0;
  private cursorY = 0;
  private sensitivity = 1;
  private inverted = false;
  private letGoAt = -Infinity;

  constructor(
    private readonly surface: HTMLElement,
    private readonly actions: MouseActions,
  ) {
    // Pointer events, not mouse events: the 3D view cancels its pointerdowns, and a
    // browser then sends no mouse events until every button is up again.
    surface.addEventListener("pointerdown", this.onDown);
    surface.addEventListener("contextmenu", this.onMenu);
    surface.addEventListener("wheel", this.onWheel, { passive: true });
    // Release and movement may land outside a surface that is not captured.
    window.addEventListener("pointerup", this.onPointer);
    window.addEventListener("pointermove", this.onPointer);
    window.addEventListener("blur", this.release);
    document.addEventListener("pointerlockchange", this.onLockChange);
    document.addEventListener("pointerlockerror", this.onRefused);
  }

  /** The mouse is flying the ship. */
  get engaged(): boolean {
    return this.captured || this.following;
  }

  get guns(): boolean {
    return this.holds(1);
  }

  get missiles(): boolean {
    return this.holds(2);
  }

  setSensitivity(multiplier: number): void {
    this.sensitivity = multiplier;
  }

  setInverted(inverted: boolean): void {
    this.inverted = inverted;
  }

  /** Off, a click on the view is just a click, and the mouse is given back. */
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) this.release();
  }

  /** Take the mouse. The browser only allows it from a click or a key press. */
  readonly engage = (): void => {
    if (!this.enabled || this.engaged || inputMode() !== "mouse") return;
    if (typeof this.surface.requestPointerLock !== "function") {
      this.onRefused();
      return;
    }
    // Chrome answers with a promise, Safari with nothing; both also fire the events.
    const asked = this.surface.requestPointerLock() as Promise<void> | undefined;
    asked?.catch(this.onRefused);
  };

  readonly release = (): void => {
    this.letGo();
    this.following = false;
    if (document.pointerLockElement === this.surface) document.exitPointerLock();
  };

  /** Let go of the triggers: only a press made from now on fires. */
  letGo(): void {
    this.buttons = 0;
    this.pressing = this.taking = false;
  }

  /** Point the aim where the nose is: nothing left to turn to. */
  recentre(nose: Direction): void {
    this.travelX = this.travelY = 0;
    this.aim.x = nose.x;
    this.aim.y = nose.y;
    this.aim.z = nose.z;
  }

  /** Move the aim by what the mouse did since the last frame, keeping it in view. */
  update(camera: CameraAxes): void {
    const { right, up, forward } = camera;
    let x: number;
    let y: number;
    if (this.following) {
      const box = this.surface.getBoundingClientRect();
      x = ((this.cursorX - box.left) / box.width - 0.5) * 2 * camera.tanX;
      y = (0.5 - (this.cursorY - box.top) / box.height) * 2 * camera.tanY;
    } else {
      const perPx = RADIANS_PER_PX * this.sensitivity;
      // Behind the view (she was knocked round): start again from the middle.
      const ahead = dot(this.aim, forward);
      x = (ahead > 0.1 ? dot(this.aim, right) / ahead : 0) + this.travelX * perPx;
      y = (ahead > 0.1 ? dot(this.aim, up) / ahead : 0) - this.travelY * perPx * (this.inverted ? -1 : 1);
    }
    this.travelX = this.travelY = 0;
    const reachX = Math.min(MAX_SIDE, camera.tanX * REACH_X);
    const reachY = camera.tanY * REACH_Y;
    x = clamp(x, -reachX, reachX);
    y = clamp(y, -reachY, reachY);
    const toX = forward.x + right.x * x + up.x * y;
    const toY = forward.y + right.y * x + up.y * y;
    const toZ = forward.z + right.z * x + up.z * y;
    // Measured, not worked out from x and y: the camera's axes are only about one long.
    const length = Math.hypot(toX, toY, toZ);
    this.aim.x = toX / length;
    this.aim.y = toY / length;
    this.aim.z = toZ / length;
  }

  private holds(button: number): boolean {
    return this.engaged && !this.taking && (this.buttons & button) !== 0;
  }

  private readonly onDown = (ev: PointerEvent): void => {
    if (!this.enabled || ev.pointerType !== "mouse") return;
    this.pressing = true;
    this.taking = !this.engaged;
    this.press(ev.buttons);
    this.engage();
  };

  private press(buttons: number): void {
    const had = this.guns;
    this.buttons = buttons;
    if (this.guns && !had) this.actions.guns();
  }

  /** A second button pressed or let go while the first is held is a "move" too. */
  private readonly onPointer = (ev: PointerEvent): void => {
    if (ev.pointerType !== "mouse") return;
    if (ev.buttons === 0) this.letGo();
    else if (this.pressing) this.press(ev.buttons);
    this.cursorX = ev.clientX;
    this.cursorY = ev.clientY;
    if (!this.captured) return;
    this.travelX += ev.movementX;
    this.travelY += ev.movementY;
  };

  private readonly onWheel = (ev: WheelEvent): void => {
    // With Ctrl it is the browser's zoom, and that is what a pinch on a trackpad sends too.
    if (!this.engaged || ev.ctrlKey) return;
    const notches = ev.deltaY / (ev.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? NOTCH_PX : NOTCH_LINES);
    // Some mice report more for one notch. It is one all the same.
    this.actions.wheel(clamp(-notches, -1, 1));
  };

  /** The right button fires; it must not open the browser's menu as well. */
  private readonly onMenu = (ev: Event): void => {
    if (this.enabled) ev.preventDefault();
  };

  private readonly onLockChange = (): void => {
    const captured = document.pointerLockElement === this.surface;
    if (captured === this.captured) return;
    this.captured = captured;
    this.travelX = this.travelY = 0;
    if (captured) this.following = false;
    else {
      this.letGoAt = performance.now();
      this.letGo();
    }
    // Granted after the match moved on.
    if (captured && !this.enabled) this.release();
  };

  private readonly onRefused = (): void => {
    if (!this.enabled || this.captured || performance.now() - this.letGoAt < RECAPTURE_WAIT_MS) return;
    this.following = true;
  };

  dispose(): void {
    this.enabled = false;
    this.release();
    this.surface.removeEventListener("pointerdown", this.onDown);
    this.surface.removeEventListener("contextmenu", this.onMenu);
    this.surface.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("pointerup", this.onPointer);
    window.removeEventListener("pointermove", this.onPointer);
    window.removeEventListener("blur", this.release);
    document.removeEventListener("pointerlockchange", this.onLockChange);
    document.removeEventListener("pointerlockerror", this.onRefused);
  }
}
