/** What a film's caption says; the kill cam's says who shot the pilot down. */
export interface KillCamCaption {
  /** The small line over the name. */
  heading?: string;
  name: string;
  /** What they fly. */
  ship: string;
  /** One of the pilot's own side. */
  friendly: boolean;
}

/**
 * What a dead pilot sees over the picture: black bars and the killer's name while
 * the kill cam runs, and how long until they fly again.
 */
export class KillCamOverlay {
  private readonly el: HTMLDivElement;
  private readonly who: HTMLDivElement;
  private readonly heading: HTMLElement;
  private readonly name: HTMLDivElement;
  private readonly ship: HTMLDivElement;
  private readonly wait: HTMLDivElement;
  private shownWait: number | null = null;

  constructor(private readonly root: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "hud-killcam";
    this.el.innerHTML = `
      <i class="hud-killcam-bar"></i><i class="hud-killcam-bar"></i>
      <div class="hud-killcam-who" aria-live="polite"><small>Shot down by</small><div class="hud-killcam-name"></div><div class="hud-killcam-ship"></div></div>
      <div class="hud-killcam-wait"></div>`;
    this.who = this.el.querySelector(".hud-killcam-who")!;
    this.heading = this.who.querySelector("small")!;
    this.name = this.el.querySelector(".hud-killcam-name")!;
    this.ship = this.el.querySelector(".hud-killcam-ship")!;
    this.wait = this.el.querySelector(".hud-killcam-wait")!;
    root.appendChild(this.el);
  }

  /** The kill cam cuts to the killer, or ends with null. */
  show(caption: KillCamCaption | null): void {
    if (!caption) {
      delete this.root.dataset["killcam"];
      return;
    }
    this.heading.textContent = caption.heading ?? "Shot down by";
    this.name.textContent = caption.name;
    this.ship.textContent = caption.ship;
    this.who.classList.toggle("friendly", caption.friendly);
    this.root.dataset["killcam"] = "";
  }

  /** Seconds until the pilot has a ship again; null when they have one, or get none. */
  setWait(sec: number | null): void {
    const shown = sec === null ? null : Math.max(1, Math.ceil(sec));
    if (shown === this.shownWait) return;
    this.shownWait = shown;
    this.wait.textContent = shown === null ? "" : `New ship in ${shown}`;
  }

  dispose(): void {
    this.show(null);
    this.el.remove();
  }
}
