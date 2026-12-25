import { Mesh, TransformNode, type Observer, type Scene } from "@babylonjs/core";
import { hardpointsOf, moduleModelPath, type ModuleConfig, type ShipConfig } from "@space-arena/shared";
import { AssetRegistry } from "../core/AssetRegistry.js";
import { headMotionOf, ModuleMount } from "../game/moduleMount.js";
import { seatModule } from "../game/ShipSocketRig.js";
import type { EditorHost, EditorPanel } from "./EditorShell.js";
import { ShipManager } from "./ShipManager.js";

const HULL_PREFIX = "shipPreviewHull.";

/**
 * ShipManager decorator that keeps the existing socket-marker editor intact
 * while adding the default fitting's physical hardware and its visibility
 * toggle. Kept separate so the mounting layer cannot interfere with gizmos.
 */
export class ShipManagerModules implements EditorPanel {
  readonly element = document.createElement("div");
  private readonly manager: ShipManager;
  private readonly assets: AssetRegistry;
  private readonly toggle = document.createElement("button");
  private readonly mounted: ModuleMount[] = [];
  private readonly nodes: TransformNode[] = [];
  private hull: Mesh | null = null;
  private showFittedModules = true;
  private readonly beforeRender: Observer<Scene>;
  private readonly unsubscribeConfig: () => void;

  constructor(
    private readonly host: EditorHost,
    report: (message: string | null) => void,
  ) {
    this.manager = new ShipManager(host, report);
    this.assets = new AssetRegistry(host.scene);

    this.toggle.type = "button";
    this.toggle.className = "ed-btn ed-ship-fitted-toggle is-active";
    this.toggle.textContent = "Show fitted modules";
    this.toggle.setAttribute("aria-pressed", "true");
    this.toggle.addEventListener("click", () => {
      this.showFittedModules = !this.showFittedModules;
      this.toggle.classList.toggle("is-active", this.showFittedModules);
      this.toggle.setAttribute("aria-pressed", String(this.showFittedModules));
      this.sync(true);
    });

    const controls = document.createElement("div");
    controls.className = "ed-toolbar";
    controls.append(this.toggle);
    this.element.append(controls, this.manager.element);

    this.beforeRender = host.scene.onBeforeRenderObservable.add(() => this.sync(false));
    this.unsubscribeConfig = host.bus.on("config:changed", () => this.sync(true));
    this.sync(true);
  }

  private previewHull(): Mesh | null {
    return this.host.scene.meshes.find((mesh): mesh is Mesh => mesh instanceof Mesh && !mesh.isDisposed() && mesh.name.startsWith(HULL_PREFIX)) ?? null;
  }

  private clear(): void {
    for (const mount of this.mounted) mount.dispose();
    for (const node of this.nodes) node.dispose();
    this.mounted.length = 0;
    this.nodes.length = 0;
  }

  private sync(force: boolean): void {
    const nextHull = this.previewHull();
    if (!force && nextHull === this.hull) return;
    this.hull = nextHull;
    this.clear();
    if (!this.showFittedModules || !nextHull) return;

    const shipId = nextHull.name.slice(HULL_PREFIX.length);
    const ship = this.host.configService.get<ShipConfig>("ship", shipId);
    if (!ship) return;
    hardpointsOf(ship).forEach((socket, hardpointIndex) => {
      const moduleId = ship.defaultFitting[hardpointIndex];
      const module = moduleId ? this.host.configService.get<ModuleConfig>("module", moduleId) : null;
      const path = moduleModelPath(ship, socket.kind, module);
      if (!path) return;
      const node = new TransformNode(`shipPreviewModule.${socket.id}`, this.host.scene);
      node.parent = nextHull;
      this.nodes.push(node);
      for (const seat of seatModule(ship, socket, node)) {
        this.mounted.push(new ModuleMount(this.assets, seat, nextHull, path, headMotionOf(module), seat.name));
      }
    });
  }

  dispose(): void {
    this.unsubscribeConfig();
    this.host.scene.onBeforeRenderObservable.remove(this.beforeRender);
    this.clear();
    this.manager.dispose();
    this.assets.dispose();
    this.element.replaceChildren();
  }
}
