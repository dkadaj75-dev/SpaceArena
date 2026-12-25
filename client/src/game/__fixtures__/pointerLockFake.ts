/**
 * Pointer lock for a test DOM, which has none. It is granted at once, the way a browser
 * grants it for a click; `refuse()` makes it answer like one that does not have it.
 */
export function fakePointerLock(surface: HTMLElement): { refuse(): void; restore(): void } {
  let owner: Element | null = null;
  let refused = false;
  const give = (next: Element | null): void => {
    owner = next;
    document.dispatchEvent(new Event("pointerlockchange"));
  };
  Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => owner });
  document.exitPointerLock = () => give(null);
  surface.requestPointerLock = () => {
    if (refused) return Promise.reject(new DOMException("refused"));
    give(surface);
    return Promise.resolve();
  };
  return {
    refuse: () => void (refused = true),
    restore: () => {
      delete (document as { pointerLockElement?: Element | null }).pointerLockElement;
      delete (document as { exitPointerLock?: () => void }).exitPointerLock;
    },
  };
}

/** A pointer event as a mouse or a finger sends it. `movementX`/`movementY` are what a captured mouse reports. */
export function pointer(type: string, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", ...init });
}
