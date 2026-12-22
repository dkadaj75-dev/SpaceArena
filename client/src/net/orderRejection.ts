import type { Order, OrderRejectReason } from "@space-arena/shared";

/**
 * What to tell the pilot about an order the server refused, or null for nothing.
 *
 * Most refusals are ordinary races: a button pressed on the tick the ship died,
 * or as the match ended. The screen already says that, and "Order rejected:
 * not-live" says it worse. A throttled FLIGHT order is silent too — the HUD
 * restates it on its own — while a throttled button press really was lost, and
 * the pilot has to press it again.
 */
export function orderRejectionText(reason: OrderRejectReason, kind: Order["kind"] | undefined): string | null {
  switch (reason) {
    case "not-live":
    case "no-entity":
      return null;
    case "rate-limited":
      return kind === "flight" ? null : "Too many commands at once — try again";
    case "bad-hardpoint":
    case "malformed":
      return "The server refused that command";
  }
}
