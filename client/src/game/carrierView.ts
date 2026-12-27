import { PBRMaterial, TransformNode, type Scene, type Vector3 } from "@babylonjs/core";
import { deckPose, deckYaw, newDeckPose, type ConfigService, type DeckPose, type GamemodeCarriers, type PropConfig } from "@space-arena/shared";
import type { AssetRegistry, ModelMaster } from "../core/AssetRegistry.js";
import type { ParticleQuality } from "./juice/ExplosionFx.js";
import type { CarrierBlast } from "./juice/CarrierBlast.js";
import { EnginePlumes } from "./juice/EnginePlume.js";

/** The material of the rooms inside (tools/arena-kit/carrier.py): its light is all baked, and no sun reaches it. */
const INDOORS = "ARENA_HALL";
/** Under way, not in a hurry. */
const THROTTLE = 0.6;

/** The team carriers on screen, each where match time says it is. */
export class CarrierViews {
  private readonly nodes: TransformNode[];
  private readonly decks: DeckPose[];
  /** By team; null where a carrier has none, or has lost them. */
  private readonly flames: (EnginePlumes | null)[] = [];
  private blast: CarrierBlast | null = null;
  private blown = false;
  /** Fetched while the match is on, so that it is there when the match ends. */
  private Blast: typeof CarrierBlast | null = null;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    assets: Pick<AssetRegistry, "ensureModel">,
    configs: ConfigService,
    private readonly rules: GamemodeCarriers,
    parent: TransformNode,
    private readonly particles: ParticleQuality,
  ) {
    this.decks = rules.props.map(newDeckPose);
    this.nodes = rules.props.map((propId, team) => {
      const node = new TransformNode(`carrier.${team}`, scene);
      node.parent = parent;
      const prop = configs.get<PropConfig>("prop", propId);
      if (prop?.render.exhaust && particles.enabled) {
        const bow = new TransformNode(`carrier.${team}.bow`, scene);
        bow.parent = node;
        bow.rotation.y = Math.PI / 2;
        this.flames[team] = new EnginePlumes(scene, bow, prop.render.exhaust, particles.budgetMultiplier);
      }
      // Loaded with the match (`preloadMatchModels`), so this is there at once.
      if (prop) void assets.ensureModel(prop.render, { mergeParts: false }).then((master) => this.stand(master, node));
      return node;
    });
    void import("./juice/CarrierBlast.js").then((module) => (this.Blast = module.CarrierBlast), () => {});
    this.sync(0);
  }

  /** Where this team's deck is, as drawn. */
  deckOf(team: number): DeckPose | null {
    return this.decks[team] ?? null;
  }

  sync(elapsed: number, dtMs = 0): void {
    this.decks.forEach((deck, team) => {
      const node = this.nodes[team]!;
      deckPose(this.rules, team, elapsed, deck);
      node.position.set(deck.x, deck.y, deck.z);
      node.rotation.y = deckYaw(deck);
    });
    for (const flames of this.flames) flames?.update(THROTTLE, 0, dtMs, true);
    this.blast?.update(dtMs);
  }

  /** The end of this team's carrier, `blastSec` from now; its engines go out at once. */
  blowUp(team: number, blastSec: number, onBlast: (at: Vector3, size: number) => void): void {
    const node = this.nodes[team];
    if (!node || this.blown) return;
    this.blown = true;
    this.flames[team]?.dispose();
    this.flames[team] = null;
    node.computeWorldMatrix(true);
    if (this.Blast) this.blast = new this.Blast(this.scene, node, blastSec, this.particles, onBlast);
  }

  dispose(): void {
    this.disposed = true;
    this.blast?.dispose();
    for (const flames of this.flames) flames?.dispose();
    for (const node of this.nodes) node.dispose();
  }

  private stand(master: ModelMaster | null, node: TransformNode): void {
    if (!master || this.disposed) return;
    const model = master.instantiateHierarchy(node, { doNotInstantiate: false });
    model?.setEnabled(true);
    for (const mesh of node.getChildMeshes()) {
      mesh.isPickable = false;
      if (mesh.material instanceof PBRMaterial && mesh.material.name === INDOORS) mesh.material.unlit = true;
    }
  }
}
