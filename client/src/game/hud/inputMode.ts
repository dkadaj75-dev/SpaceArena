/**
 * Whether the player is using a mouse or their fingers. The flight controls, the
 * keys printed on the buttons and the lessons' hints all depend on it.
 *
 * It starts from what the device says and then follows the last thing used, so a
 * laptop with a touch screen gets whichever the player reaches for.
 */
export type InputMode = "mouse" | "touch";

let mode: InputMode =
  typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? "touch" : "mouse";

export function inputMode(): InputMode {
  return mode;
}

export function setInputMode(next: InputMode): void {
  mode = next;
}

/** Follow the pointers from now on. Returns the way to stop. */
export function trackInputMode(target: Pick<Window, "addEventListener" | "removeEventListener"> = window): () => void {
  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.pointerType === "mouse") mode = "mouse";
    else if (ev.pointerType === "touch" || ev.pointerType === "pen") mode = "touch";
  };
  // Capture: the mode is settled before any control sees the press.
  target.addEventListener("pointerdown", onPointerDown, true);
  return () => target.removeEventListener("pointerdown", onPointerDown, true);
}
