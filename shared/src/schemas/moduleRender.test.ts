import { describe, expect, it } from "vitest";
import { moduleSchema } from "./module.js";
import { moduleModelPath, modulePicturePath, type ShipConfig } from "./ship.js";

const MODULE = {
  id: "module.render-test",
  type: "module",
  version: 1,
  name: "Render Test",
  family: "utility",
  level: 1,
  activation: { deployTime: 0, retractTime: 0 },
  ui: { icon: "[ICON: utility]", label: "Test" },
  price: 0,
  requiresLevel: 1,
} as const;

describe("module render schema", () => {
  const render = { model: "modules/models/{style}/test.glb", picture: "modules/pictures/{style}/test.webp" };
  const module = moduleSchema.parse({ ...MODULE, render });
  const ship = { render: { recipe: "ship", moduleStyle: "sleek" } } satisfies Pick<ShipConfig, "render">;
  const bare = { render: { recipe: "ship" } } satisfies Pick<ShipConfig, "render">;

  it("takes a model with or without a picture, and neither for a module inside the hull", () => {
    expect(module.render).toEqual(render);
    expect(moduleSchema.parse({ ...MODULE, render: { model: render.model } }).render).toEqual({ model: render.model });
    expect(moduleSchema.parse(MODULE).render).toBeUndefined();
  });

  it("fills in the style of the ship that carries it", () => {
    expect(moduleModelPath(ship, "hardpoint", module)).toBe("modules/models/sleek/test.glb");
    expect(modulePicturePath(ship, module)).toBe("modules/pictures/sleek/test.webp");
  });

  it("covers an empty hardpoint, and shows nothing inside a hull or on one with its own guns", () => {
    expect(moduleModelPath(ship, "hardpoint", null)).toBe("modules/models/sleek/empty.glb");
    expect(moduleModelPath(ship, "internal", module)).toBeNull();
    expect(moduleModelPath(ship, "hardpoint", {})).toBeNull();
    expect(moduleModelPath(bare, "hardpoint", module)).toBeNull();
    expect(modulePicturePath(bare, module)).toBeNull();
  });
});
