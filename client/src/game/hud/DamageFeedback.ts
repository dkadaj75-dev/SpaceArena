import type { EntityId, SimEvent } from "@space-arena/shared";

const VIGNETTE_MS = 350;

/**
 * Damage feedback (§6 1.8): a brief red vignette flash when the player takes
 * damage, and word of every shot of theirs that lands. The flash is a pure CSS
 * animation restarted via reflow — no per-frame work beyond a countdown.
 */
export class DamageFeedback {
  private readonly vignette: HTMLDivElement;
  private vignetteMs = 0;

  constructor(
    root: HTMLElement,
    private readonly playerId: EntityId,
    private readonly onHit: () => void,
  ) {
    this.vignette = document.createElement("div");
    this.vignette.className = "hud-vignette";
    root.appendChild(this.vignette);
  }

  consumeEvents(events: readonly SimEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.type !== "damage") continue;
      if (ev.targetId === this.playerId) {
        this.flashVignette();
      } else if (ev.sourceId === this.playerId) {
        this.onHit();
      }
    }
  }

  private flashVignette(): void {
    this.vignette.classList.remove("flash");
    // Force reflow so the animation restarts even if it's still playing.
    void this.vignette.offsetWidth;
    this.vignette.classList.add("flash");
    this.vignetteMs = VIGNETTE_MS;
  }

  update(dtMs: number): void {
    if (this.vignetteMs > 0) {
      this.vignetteMs -= dtMs;
      if (this.vignetteMs <= 0) this.vignette.classList.remove("flash");
    }
  }

  dispose(): void {
    this.vignette.remove();
  }
}
