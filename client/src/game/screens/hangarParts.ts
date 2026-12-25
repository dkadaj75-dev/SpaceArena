import type { ModuleConfig, ShipConfig, StatOp, UpgradeConfig } from "@space-arena/shared";
import { mainFigure, slotName, type FitFigure } from "../hangarDeck.js";
import type { HangarSlot } from "../hangarFitting.js";
import type { HangarSkinEntry } from "../hangarSkins.js";
import { statOpStats, type ModuleStat } from "../moduleSummary.js";
import { priceLabel } from "../shopModel.js";
import { modulePicture } from "./modulePicture.js";

/** The pieces the hangar screen is made of. Each builds one element; none of them holds state. */

export function el(tag: string, className = "", text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  if (text) node.textContent = text;
  node.addEventListener("click", onClick);
  return node;
}

/** A module on offer, with its numbers on this ship. `lock` says why it cannot be fitted yet. */
export function moduleCard(
  ship: ShipConfig,
  module: ModuleConfig,
  stats: readonly ModuleStat[],
  lock: string | null,
  onPick: () => void,
): HTMLButtonElement {
  const card = button(`hangar-card${lock ? " locked" : ""}`, "", onPick);
  card.dataset["module"] = module.id;
  const name = module.name ?? module.id;
  const figures = el("span", "hangar-card-stat");
  figures.append(el("span", "", mainFigure(stats)));
  if (module.power?.draw) {
    const power = el("span", "hangar-power", String(module.power.draw));
    power.title = `Uses ${module.power.draw} power`;
    figures.append(power);
  }
  card.append(modulePicture(ship, module, "hangar-pic"), el("span", "hangar-card-name", name), figures);
  if (lock) card.append(el("span", "hangar-card-tag", lock));
  card.setAttribute("aria-label", lock ? `${name}, ${lock.toLowerCase()}` : name);
  return card;
}

/** What is in one socket now, rewritten in place so the tile keeps its focus. */
export function fillSlotTile(tile: HTMLButtonElement, ship: ShipConfig, slot: HangarSlot, module: ModuleConfig | undefined): void {
  const place = slotName(slot.socketId);
  const fitted = module ? (module.name ?? module.id) : "Empty";
  tile.classList.toggle("filled", !!module);
  tile.dataset["module"] = slot.moduleId ?? "";
  tile.title = `${place}: ${fitted}`;
  tile.setAttribute("aria-label", tile.title);
  const words = el("span", "hangar-slot-words");
  words.append(el("span", "hangar-slot-place", place), el("span", "hangar-slot-label", fitted));
  tile.replaceChildren(module ? modulePicture(ship, module, "hangar-pic") : el("span", "hangar-pic symbol", "+"), words);
}

export interface HangarMark {
  root: HTMLButtonElement;
  tag: HTMLElement;
  name: HTMLElement;
  /** How wide the label is, in pixels: read when its words change, not every frame. */
  width: number;
}

/** The marker that floats over a hardpoint of the ship. */
export function hardpointMark(slot: HangarSlot, onPick: () => void): HangarMark {
  const root = button("hangar-mark", "", onPick);
  root.dataset["socket"] = slot.socketId;
  const tag = el("span", "hangar-mark-tag");
  const name = el("b");
  tag.append(el("em", "", slotName(slot.socketId)), name);
  root.append(el("i", "hangar-mark-ring"), el("i", "hangar-mark-line"), tag);
  return { root, tag, name, width: 0 };
}

/**
 * One reading of the fit: what it was, and where it lands. A plain arrow between
 * two readings, because a signed or pointed one was read as "this much more".
 */
export function specCell({ key, label, value, after, trend, warn, fraction, afterFraction }: FitFigure): HTMLElement {
  const cell = el("div", `hangar-spec${warn ? " warn" : ""}`);
  cell.dataset["key"] = key;
  const read = el("div", "hangar-spec-read");
  read.append(el("span", "hangar-spec-value", value));
  if (after !== null) read.append(el("span", `hangar-spec-after ${trend}`, after));
  const bar = el("div", "hangar-spec-bar");
  const same = el("i");
  same.style.width = `${Math.min(fraction, afterFraction) * 100}%`;
  const change = el("i", trend);
  change.style.width = `${Math.abs(afterFraction - fraction) * 100}%`;
  bar.append(same, change);
  cell.append(el("span", `hangar-spec-label${key === "power" ? " hangar-power" : ""}`, label), read, bar);
  return cell;
}

/** The numbers behind one module, for the pilot who wants to know before swapping. */
export function moduleDetail(module: ModuleConfig, stats: readonly ModuleStat[]): HTMLElement[] {
  const chips = stats.slice(0, 6).map(({ label, value }) => {
    const chip = el("span", "hangar-chip");
    chip.append(el("em", "", label), el("b", "", value));
    return chip;
  });
  return [el("strong", "", module.name ?? module.id), ...chips];
}

export function skinCard(skin: HangarSkinEntry, onPick: () => void): HTMLButtonElement {
  const card = button(`hangar-skin${skin.equipped ? " equipped" : ""}${skin.owned ? "" : " unowned"}`, "", onPick);
  card.dataset["cosmetic"] = skin.id;
  card.style.setProperty("--skin-primary", skin.primary);
  card.style.setProperty("--skin-accent", skin.accent);
  const state = skin.equipped ? "ON THE SHIP" : skin.owned ? "" : priceLabel(skin.price);
  card.append(el("span", "hangar-skin-swatch"), el("span", "hangar-skin-name", skin.name), el("span", "hangar-skin-state", state));
  card.disabled = skin.equipped;
  return card;
}

/** What the next level of an upgrade brings, over a ship that was never upgraded. */
function upgradeEffect(config: UpgradeConfig | undefined, next: number): string {
  const level = config?.levels[next];
  if (!level) return "Fully upgraded";
  const ops = [
    ...Object.entries(level.add ?? {}).map(([target, value]) => ({ target: `core.${target}`, op: "add", value }) as StatOp),
    ...Object.entries(level.mul ?? {}).map(([target, value]) => ({ target: `core.${target}`, op: "mul", value }) as StatOp),
  ].filter((op) => op.value !== (op.op === "mul" ? 1 : 0));
  return statOpStats(ops).map(({ label, value }) => `${label} ${value}`).join(", ") || "Unlocks the next levels";
}

export function upgradeRow(
  label: string,
  config: UpgradeConfig | undefined,
  level: number,
  affordable: (price: number) => boolean,
  onBuy: () => void,
): HTMLElement {
  const row = el("div", "hangar-upgrade-row");
  const words = el("div", "hangar-upgrade-words");
  words.append(el("strong", "", label), el("span", "", upgradeEffect(config, level)));
  const pips = el("span", "hangar-pips");
  for (let i = 0; i < (config?.levels.length ?? 1); i++) pips.append(el("i", i < level ? "filled" : ""));
  const next = config?.levels[level];
  const buy = button("hangar-btn", next ? priceLabel(next.price) : "MAX", onBuy);
  buy.disabled = !next || !affordable(next.price);
  if (next) buy.setAttribute("aria-label", `Upgrade ${label} to level ${level + 1}, ${buy.textContent}`);
  row.append(words, pips, buy);
  return row;
}
