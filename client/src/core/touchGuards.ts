/**
 * Browser-level gesture guards for the game shell. Canvas is intentionally
 * exempt: TacticalCamera owns its touch/pinch controls there (notably in the
 * hangar and dev editor), with touch-action:none already preventing page zoom.
 */
const DOUBLE_TAP_WINDOW_MS = 300;
/** Magnified by more than this, the page is zoomed; less is rounding. */
const ZOOMED_ABOVE = 1.01;
/** The zoom counts as finished once it has not changed for this long. */
const ZOOM_SETTLE_MS = 250;
const INTERACTIVE_TARGET = [
  "canvas",
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "[contenteditable]",
  "[role=button]",
  "[data-hud-control]",
  ".hud-root",
  ".sa-editor",
].join(",");

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_TARGET) !== null;
}

function isCanvasTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("canvas") !== null;
}

function isScrollableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  // A touch event keeps its original touchstart target while it moves. Walk
  // that target's ancestors so the menu and editor's intentionally scrollable
  // panes retain native scrolling, while the fixed game shell cannot bounce.
  for (let element: Element | null = target; element; element = element.parentElement) {
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (!style) continue;
    if ([style.overflow, style.overflowX, style.overflowY].some((value) => /^(auto|scroll|overlay)$/.test(value))) {
      return true;
    }
  }
  return false;
}

/**
 * A page that got zoomed anyway must not stay that way: the guards that keep a
 * pinch from zooming in would also keep it from zooming out. While it is zoomed
 * they stand aside (`data-sa-zoomed`, see index.html), and once the zoom has
 * settled the page scale is asked for again, which resets it where the browser
 * lets a page do that.
 */
function watchZoom(target: Document): { zoomed: () => boolean; dispose: () => void } {
  const view = target.defaultView?.visualViewport;
  if (!view) return { zoomed: () => false, dispose: () => {} };
  const root = target.documentElement;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const zoomed = (): boolean => view.scale > ZOOMED_ABOVE;
  const askAgain = (): void => {
    const meta = target.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta || !zoomed()) return;
    const { content } = meta;
    // Only a change is acted on.
    meta.content = `${content}, minimum-scale=1.0`;
    setTimeout(() => (meta.content = content), ZOOM_SETTLE_MS);
  };
  const onResize = (): void => {
    root.toggleAttribute("data-sa-zoomed", zoomed());
    clearTimeout(settle);
    if (zoomed()) settle = setTimeout(askAgain, ZOOM_SETTLE_MS);
  };
  view.addEventListener("resize", onResize);
  return {
    zoomed,
    dispose: () => {
      view.removeEventListener("resize", onResize);
      clearTimeout(settle);
      root.removeAttribute("data-sa-zoomed");
    },
  };
}

/** Install iOS pinch and page double-tap zoom guards once for this document. */
export function installTouchGuards(target: Document = document): () => void {
  const existing = target.documentElement.dataset["saTouchGuardsInstalled"];
  if (existing === "true") return () => {};
  target.documentElement.dataset["saTouchGuardsInstalled"] = "true";

  const zoom = watchZoom(target);
  const preventBrowserGesture = (event: Event): void => {
    // Canvas owns its own pinch controls; every other surface is page UI.
    if (!event.cancelable || zoom.zoomed()) return;
    if (!isCanvasTarget(event.target)) event.preventDefault();
  };
  const preventPageScroll = (event: TouchEvent): void => {
    // `cancelable` first (2026-08-23). Once a touch gesture has been handed to
    // the compositor the browser sends UNCANCELABLE `touchmove`s, and calling
    // preventDefault on one is refused with a console ERROR — 414 of them in a
    // single playtest, one per steering frame, burying every real message
    // (playtest finding 13). Nothing is lost by declining: a move the browser
    // will not let us cancel is one we could not have cancelled anyway.
    if (!event.cancelable || zoom.zoomed()) return;
    // Two fingers on a list are the start of a pinch, not a scroll.
    const pinch = (event.touches?.length ?? 0) > 1;
    if (!isCanvasTarget(event.target) && (pinch || !isScrollableTarget(event.target))) event.preventDefault();
  };
  let lastTouchEnd = -Infinity;
  const preventDoubleTapZoom = (event: TouchEvent): void => {
    if (isInteractiveTarget(event.target)) return;
    const elapsed = event.timeStamp - lastTouchEnd;
    if (elapsed > 0 && elapsed < DOUBLE_TAP_WINDOW_MS && event.cancelable) event.preventDefault();
    lastTouchEnd = event.timeStamp;
  };

  target.addEventListener("gesturestart", preventBrowserGesture, { passive: false });
  target.addEventListener("gesturechange", preventBrowserGesture, { passive: false });
  target.addEventListener("gestureend", preventBrowserGesture, { passive: false });
  target.addEventListener("touchmove", preventPageScroll, { passive: false });
  target.addEventListener("touchend", preventDoubleTapZoom, { passive: false });

  return () => {
    target.documentElement.dataset["saTouchGuardsInstalled"] = "";
    zoom.dispose();
    target.removeEventListener("gesturestart", preventBrowserGesture);
    target.removeEventListener("gesturechange", preventBrowserGesture);
    target.removeEventListener("gestureend", preventBrowserGesture);
    target.removeEventListener("touchmove", preventPageScroll);
    target.removeEventListener("touchend", preventDoubleTapZoom);
  };
}
