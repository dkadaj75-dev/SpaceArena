import { modulePicturePath, type ModuleConfig, type ShipConfig } from "@space-arena/shared";
import { moduleIconId, moduleIconSvg } from "../hud/moduleIcons.js";
import { contentUrl } from "../skinTexture.js";

/** What kind of module it is, as a symbol (class `symbol`). */
export function moduleSymbol(_ship: Pick<ShipConfig, "render">, module: ModuleConfig, className: string): HTMLElement {
  const frame = document.createElement("span");
  frame.className = `${className} symbol`;
  frame.innerHTML = moduleIconSvg(moduleIconId(module));
  return frame;
}

/** The module as it looks on this ship, or its symbol when it sits inside the hull and cannot be seen. */
export function modulePicture(ship: Pick<ShipConfig, "render">, module: ModuleConfig, className: string): HTMLElement {
  const path = modulePicturePath(ship, module);
  if (!path) return moduleSymbol(ship, module, className);
  const frame = document.createElement("span");
  frame.className = className;
  const image = document.createElement("img");
  image.alt = "";
  image.draggable = false;
  image.decoding = "async";
  image.loading = "lazy";
  image.addEventListener("error", () => frame.replaceWith(moduleSymbol(ship, module, className)), { once: true });
  image.src = contentUrl(path);
  frame.append(image);
  return frame;
}
