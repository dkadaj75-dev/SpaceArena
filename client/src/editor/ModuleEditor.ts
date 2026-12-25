import { TransformNode, Vector3 } from "@babylonjs/core";
import { moduleModelPath, moduleSchema, type ModuleConfig, type ShipConfig } from "@space-arena/shared";
import type { EditorHost, EditorPanel } from "./EditorShell.js";
import { SchemaFormGen } from "./SchemaFormGen.js";
import { saveConfig } from "./saveConfig.js";
import { applicationNotice } from "./applicationScope.js";
import { moduleIconId, moduleIconSvg } from "../game/hud/moduleIcons.js";
import { AssetRegistry } from "../core/AssetRegistry.js";
import { headMotionOf, ModuleMount } from "../game/moduleMount.js";
import { EditorStage } from "./EditorStage.js";
import { FieldFilter, filterTree } from "./fieldFilter.js";
import "./ModuleEditor.css";

/** Room between two previewed modules, in world units (a large one is half as wide). */
const PREVIEW_SPACING = 1;

/** First free `module.custom-N` id shared by New and Duplicate. */
export function nextModuleId(existing: readonly string[]): string {
  let n = 1;
  while (existing.includes(`module.custom-${n}`)) n++;
  return `module.custom-${n}`;
}

/**
 * Schema-driven module authoring panel. The picker/clone actions are bespoke;
 * every config field is rendered by SchemaFormGen from `moduleSchema`.
 */
export class ModuleEditor implements EditorPanel {
  readonly element = document.createElement("div");
  private selectedId: string | null = null;
  private form: SchemaFormGen<ModuleConfig> | null = null;
  private readonly iconPreview = document.createElement("div");
  private readonly previewRoot: TransformNode;
  private readonly assets: AssetRegistry;
  private readonly stage: EditorStage;
  private readonly previews: ModuleMount[] = [];
  private previewRevision = 0;
  private pendingModelApply: Promise<void> | null = null;
  private readonly previewStatus = document.createElement("div");
  /**
   * The tallest panel in the suite — 21 sections and 82 inputs, 1826px of form
   * in a 276px window, with a 58-entry dropdown as the only way through it.
   * Built once and re-appended by render(), so the query survives a module
   * switch and the box does not lose focus mid-word.
   */
  private readonly search = new FieldFilter({
    placeholder: "e.g. damage, cooldownMs",
    onQuery: (query) => { if (this.form) filterTree(this.form.element, query, { openGroups: true }); },
  });

  constructor(
    private readonly host: EditorHost,
    private readonly report: (message: string | null) => void,
  ) {
    this.previewRoot = new TransformNode("editorModulePreview", host.scene);
    this.assets = new AssetRegistry(host.scene);
    this.stage = new EditorStage(host.scene);
    host.setArenaVisible(false);
    this.stage.setEnabled(true);
    this.selectedId = host.configService.getAll<ModuleConfig>("module")[0]?.id ?? null;
    this.iconPreview.className = "ed-module-icon-preview";
    this.iconPreview.setAttribute("aria-label", "Resolved module icon preview");
    this.previewStatus.className = "ed-hint ed-module-preview-status";
    this.render();
  }

  private render(): void {
    this.element.replaceChildren();
    const configs = this.host.configService.getAll<ModuleConfig>("module");
    const toolbar = document.createElement("div");
    toolbar.className = "ed-toolbar";
    const title = document.createElement("span");
    title.className = "ed-label";
    title.textContent = "Module";
    const select = document.createElement("select");
    select.className = "ed-select";
    for (const config of configs) {
      select.append(new Option(config.name ?? config.id, config.id, false, config.id === this.selectedId));
    }
    select.addEventListener("change", () => {
      this.selectedId = select.value;
      this.render();
    });
    const add = this.button("New module", () => this.cloneSelected(configs, false));
    const duplicate = this.button("Duplicate", () => this.cloneSelected(configs, true));
    const save = this.button("Save to disk", () => void this.save(), "ed-btn--primary");
    toolbar.append(title, select, add, duplicate, save, this.search.element);
    this.element.append(toolbar, applicationNotice("module"));

    const selected = configs.find((config) => config.id === this.selectedId);
    if (!selected) {
      const empty = document.createElement("div");
      empty.className = "ed-empty";
      empty.textContent = "No module configs loaded.";
      this.element.append(empty);
      return;
    }
    this.form = new SchemaFormGen<ModuleConfig>({
      schema: moduleSchema,
      value: selected,
      configService: this.host.configService,
      onProblem: (problem) => this.report(problem ? `${selected.id} ${problem.path}: ${problem.message}` : null),
      onSaved: (value) => {
        this.updateIconPreview(value);
        this.applyPreview(value);
        queueMicrotask(() => this.mountIconPreview());
      },
    });
    this.updateIconPreview(selected);
    this.element.append(this.previewStatus, this.form.element);
    this.search.watch(this.form.element);
    this.mountIconPreview();
    this.applyPreview(selected);
  }

  private cloneSelected(configs: ModuleConfig[], duplicate: boolean): void {
    const template = configs.find((config) => config.id === this.selectedId) ?? configs[0];
    if (!template) {
      this.report("Cannot create a module: no template loaded.");
      return;
    }
    const id = nextModuleId(configs.map((config) => config.id));
    const clone: ModuleConfig = {
      ...structuredClone(template),
      id,
      name: duplicate ? `${template.name} Copy` : id,
    };
    const result = this.host.configService.replace(clone);
    if (!result.ok) {
      this.report(result.errors.map((error) => error.message).join("; "));
      return;
    }
    this.selectedId = id;
    this.render();
  }

  private updateIconPreview(config: ModuleConfig): void {
    const id = moduleIconId(config);
    this.iconPreview.dataset.iconId = id;
    this.iconPreview.innerHTML = moduleIconSvg(id);
  }

  /** Stage the module on every kind of hull at once: one model per ship style, side by side. */
  private applyPreview(config: ModuleConfig): void {
    const revision = ++this.previewRevision;
    this.clearPreview();
    const styles = new Map<string, ShipConfig>();
    for (const ship of this.host.configService.getAll<ShipConfig>("ship")) {
      const style = ship.render.moduleStyle;
      if (style && !styles.has(style) && config.render) styles.set(style, ship);
    }
    const hulls = [...styles.values()];
    this.previewStatus.textContent = config.render
      ? `3D preview: ${hulls.length ? `loading ${config.render.model}` : "no ship has a module style"}`
      : "3D preview: none, this module sits inside the hull";
    this.previewStatus.dataset.previewKind = config.render ? "loading" : "none";
    this.focusCamera(hulls.length);

    const pending = Promise.all(hulls.map(async (ship, i) => {
      const path = moduleModelPath(ship, "hardpoint", config)!;
      await this.assets.ensureModel(ship.render);
      if (revision !== this.previewRevision) return null;
      const node = new TransformNode(`modulePreview.${ship.render.moduleStyle}`, this.host.scene);
      node.parent = this.previewRoot;
      node.position.x = (i - (hulls.length - 1) / 2) * PREVIEW_SPACING;
      const mount = new ModuleMount(this.assets, node, this.assets.getShipMaster(ship.render), path, headMotionOf(config), node.name);
      this.previews.push(mount);
      return (await mount.ready) ? null : path;
    })).then((results) => {
      if (revision !== this.previewRevision || hulls.length === 0) return;
      const missing = results.filter((path): path is string => path !== null);
      this.previewStatus.textContent = missing.length ? `3D preview: missing ${missing.join(", ")}` : `3D preview: ${config.render!.model}`;
      this.previewStatus.dataset.previewKind = missing.length ? "missing" : "model";
      this.report(missing.length ? `${config.id}: "${missing[0]}" failed to load — check the path (content-relative).` : null);
    });
    this.pendingModelApply = pending;
    void pending.finally(() => {
      if (this.pendingModelApply === pending) this.pendingModelApply = null;
    });
  }

  private clearPreview(): void {
    for (const mount of this.previews) {
      mount.dispose();
      mount.socket.dispose();
    }
    this.previews.length = 0;
  }

  /** Frame the row of modules in the shell's shared orbitable editor stage. */
  private focusCamera(count: number): void {
    const camera = this.host.scene.activeCamera as unknown as {
      setTarget?: (target: Vector3) => void;
      radius?: number;
      beta?: number;
    };
    camera?.setTarget?.(Vector3.Zero());
    if (camera && typeof camera.radius === "number") {
      camera.radius = Math.max(1.6, count * PREVIEW_SPACING);
      camera.beta = 1.1;
    }
  }

  /** Keep the preview physically beside the generic `ui` group after each form re-render. */
  private mountIconPreview(): void {
    const groups = this.form?.element.querySelectorAll<HTMLDetailsElement>("details.ed-group") ?? [];
    for (const group of groups) {
      const summary = group.firstElementChild;
      if (!(summary instanceof HTMLElement) || summary.tagName !== "SUMMARY" || summary.textContent !== "ui") continue;
      group.classList.add("ed-module-ui-group");
      summary.after(this.iconPreview);
      return;
    }
  }

  private button(label: string, action: () => void, extraClass = ""): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `ed-btn ${extraClass}`.trim();
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }

  async save(): Promise<void> {
    if (this.pendingModelApply) await this.pendingModelApply;
    if (!this.form) return;
    const error = await saveConfig(this.form.getValue());
    if (error) this.report(error);
  }

  dispose(): void {
    this.search.dispose();
    this.previewRevision++;
    this.clearPreview();
    this.previewRoot.dispose(false, true);
    this.assets.dispose();
    this.stage.dispose();
    this.element.replaceChildren();
  }
}
