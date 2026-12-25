import { afterEach, describe, expect, it } from "vitest";
import { pointer } from "../__fixtures__/pointerLockFake.js";
import { inputMode, setInputMode, trackInputMode } from "./inputMode.js";

describe("trackInputMode", () => {
  afterEach(() => setInputMode("mouse"));

  it("follows whatever the player last pressed with, before any control sees the press", () => {
    const stop = trackInputMode();
    const button = document.createElement("button");
    document.body.append(button);
    let seen = "";
    button.addEventListener("pointerdown", (ev) => {
      seen = inputMode();
      ev.stopPropagation();
    });
    button.dispatchEvent(pointer("pointerdown", { pointerType: "touch" }));
    expect(seen).toBe("touch");
    button.dispatchEvent(pointer("pointerdown", { pointerType: "mouse" }));
    expect(inputMode()).toBe("mouse");
    button.dispatchEvent(pointer("pointerdown", { pointerType: "pen" }));
    expect(inputMode()).toBe("touch");
    stop();
    button.dispatchEvent(pointer("pointerdown", { pointerType: "mouse" }));
    expect(inputMode()).toBe("touch");
    button.remove();
  });
});
