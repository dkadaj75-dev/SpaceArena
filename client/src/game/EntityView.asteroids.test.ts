import { NullEngine, Scene } from "@babylonjs/core";
import { describe, expect, it } from "vitest";
import type { AsteroidSnapshot, ConfigService, Snapshot } from "@space-arena/shared";
import { ViewManager } from "./EntityView.js";
import { DEFAULT_JUICE_SETTINGS } from "./juice/juiceSettings.js";

const ROCK = { id: "asteroid.test", type: "asteroid", render: { recipe: "asteroid.basic" } };
const rock = (state: string): AsteroidSnapshot => ({ id: 5, configId: ROCK.id, pos: { x: 3, y: 0, z: 0 }, radius: 4, state }) as unknown as AsteroidSnapshot;
const frame = (elapsed: number, state: string): Snapshot =>
  ({ tick: 1, elapsed, phase: "live", countdownRemaining: 0, teamScores: [], winnerTeam: null, ships: [], asteroids: [rock(state)], projectiles: [], decoys: [], flags: [] });

describe("a destroyed asteroid", () => {
  it("shrinks away once, and does not come back for as long as the match goes on listing it", () => {
    const scene = new Scene(new NullEngine());
    const configs = {
      get: (type: string, id: string) => (type === "asteroid" && id === ROCK.id ? ROCK : undefined),
      getAll: (type: string) => (type === "tuning" ? [{ projectilePoolSize: 1, beamFadeMs: 120 }] : []),
    } as unknown as ConfigService;
    const view = new ViewManager(scene, configs, () => undefined, {
      projectiles: { useInstances: true },
      particles: { enabled: false, budgetMultiplier: 0, maxEmitterCapacity: 0 },
      asteroids: { lodMediumDistance: 0, lodLowDistance: 0, lodCullDistance: 0 },
    }, { juice: DEFAULT_JUICE_SETTINGS, playerId: 1 });
    const size = (): number => scene.meshes.find((mesh) => mesh.name === "asteroid.5")?.scaling.x ?? 0;

    const intact = frame(1, "intact");
    view.render(intact, intact, 1, 16);
    const whole = size();
    expect(whole).toBeGreaterThan(0);

    const gone = frame(1.1, "destroyed");
    view.consumeEvents([{ type: "entityDestroyed", entityId: 5, killerId: 1, isAsteroid: true, pos: { x: 3, y: 0, z: 0 } }], gone);
    let last = whole;
    for (let ms = 0; ms < 3000; ms += 16) {
      view.render(gone, gone, 1, 16);
      expect(size(), `at ${ms} ms`).toBeLessThanOrEqual(last);
      last = size();
    }
    expect(last).toBe(0);
    view.dispose();
  });
});
