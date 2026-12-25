import { TURN_SIGN_FOR_SCREEN_RIGHT } from "../chaseCamera.js";

/**
 * The pure input math behind the flight controls: a thumb on the stick → `turn`
 * and `pitchStick`, and which key does what. No DOM and no config service, so
 * every mapping (above all the SIGNS) is unit-testable.
 */

export interface Direction {
  x: number;
  y: number;
  z: number;
}

export const dot = (a: Direction, b: Direction): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** One frame of pilot intent — the payload of a `flight` order. */
export interface FlightInputState {
  /** 0..1 */
  throttle: number;
  /** -1..1, sim convention (positive INCREASES heading). */
  turn: number;
  /** -1..1, sim convention (positive noses UP — BUBBLE.md §A). */
  pitchStick: number;
  /** World direction to turn the nose to (the mouse), in place of the two axes above. */
  aim: Direction | null;
  /** Roll back upright while flying. */
  level: boolean;
  boost: boolean;
  /** Weapons being fired: bit `i` is the weapon in hardpoint `i`. */
  triggers: number;
}

/**
 * Sign a stick pushed toward the BOTTOM of the screen carries as a sim
 * `pitchStick`, before the player's invert preference. Screen y grows downward
 * and "push up = climb" (a positive pitch), so pushing down noses down: −1.
 */
export const PITCH_SIGN_FOR_STICK_DOWN = -1;

export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/**
 * A thumb `dxPx`/`dyPx` away from the middle of the stick → the two steering axes.
 *
 * Travel inside `deadzone` (a share of the radius) is a resting thumb; the rest is
 * stretched back to 0..1, so the rim always means "as hard as she turns". `expo`
 * shapes how fast it gets there: above 1 is finer near the middle.
 */
export function steerFromStick(
  dxPx: number,
  dyPx: number,
  radiusPx: number,
  deadzone: number,
  expo: number,
  invertPitch: boolean,
): { turn: number; pitchStick: number } {
  const distance = Math.hypot(dxPx, dyPx);
  const travel = radiusPx > 0 ? Math.min(1, distance / radiusPx) : 0;
  if (travel <= deadzone) return { turn: 0, pitchStick: 0 };
  const push = Math.pow((travel - deadzone) / (1 - deadzone), expo);
  return {
    turn: (dxPx / distance) * push * TURN_SIGN_FOR_SCREEN_RIGHT,
    pitchStick: (dyPx / distance) * push * PITCH_SIGN_FOR_STICK_DOWN * (invertPitch ? -1 : 1),
  };
}

export type FlightKey = "left" | "right" | "up" | "down" | "faster" | "slower" | "boost" | "guns" | "missiles";

/**
 * What each key does, by its PLACE on the keyboard (`KeyboardEvent.code`): the same
 * finger on a QWERTY, an AZERTY or a QWERTZ board. The letter on it may differ, so
 * whatever prints one asks {@link keyLetter}.
 */
const FLIGHT_KEYS: Readonly<Record<string, FlightKey>> = {
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  KeyW: "faster",
  KeyS: "slower",
  ShiftLeft: "boost",
  ShiftRight: "boost",
  Space: "guns",
  KeyE: "missiles",
};

export function flightKeyOf(code: string): FlightKey | null {
  return FLIGHT_KEYS[code] ?? null;
}

/** 1..9 for the number row, or null. */
export function numberKeyOf(code: string): number | null {
  const digit = /^Digit([1-9])$/.exec(code);
  return digit ? Number(digit[1]) : null;
}

/** Letters found out so far, by `code`. */
const letters = new Map<string, string>();

/** What is printed on a letter key: the W of a QWERTY board is the Z of an AZERTY one. */
export function keyLetter(code: string): string {
  return letters.get(code) ?? code.replace("Key", "");
}

/** Learn a key's letter from a press of it. Returns whether that was news. */
export function learnKeyLetter(code: string, key: string): boolean {
  if (!code.startsWith("Key") || key.length !== 1) return false;
  const letter = key.toUpperCase();
  if (letter === keyLetter(code)) return false;
  letters.set(code, letter);
  return true;
}

/** Ask the browser for all of them. Only some answer; the others teach us key by key. */
export async function learnKeyboard(browser: unknown = navigator): Promise<void> {
  const { keyboard } = browser as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } };
  try {
    const layout = await keyboard?.getLayoutMap?.();
    layout?.forEach((key, code) => learnKeyLetter(code, key));
  } catch {
    // Not allowed here, so the letters stay as they are.
  }
}

/** Whether any of the keys down (by `code`) does `action`. */
export function keyHeld(down: ReadonlySet<string>, action: FlightKey): boolean {
  for (const code of down) if (FLIGHT_KEYS[code] === action) return true;
  return false;
}
