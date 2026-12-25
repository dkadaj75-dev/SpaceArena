import { modulePicturePath, type ModuleConfig, type ShipConfig } from "@space-arena/shared";
import { moduleIconId, moduleIconSvg } from "../hud/moduleIcons.js";
import { contentUrl } from "../skinTexture.js";

/**
 * The module as it looks on this ship, or its symbol (class `symbol`) when it sits
 * inside the hull and cannot be seen.
 */
export function modulePicture(ship: Pick<ShipConfig, "render">, module: ModuleConfig, className: string): HTMLElement {
  const frame = document.createElement("span");
  frame.className = className;
  const symbol = (): void => {
    frame.classList.add("symbol");
    frame.innerHTML = moduleIconSvg(moduleIconId(module));
  };
  const path = modulePicturePath(ship, module);
  if (!path) {
    symbol();
    return frame;
  }
  const image = document.createElement("img");
  image.alt = "";
  image.draggable = false;
  image.decoding = "async";
  image.loading = "lazy";
  image.addEventListener("error", symbol, { once: true });
  image.src = contentUrl(path);
  frame.append(image);
  return frame;
}
