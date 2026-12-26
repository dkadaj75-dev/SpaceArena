import { z } from "zod";
import type { ConfigService } from "../core/ConfigService.js";
import { baseShape } from "./base.js";

export const progressionSchema = z.object({
  ...baseShape("progression"),
  /** XP required to reach each level index (index 0 = level 1). */
  xpCurve: z.array(z.number().nonnegative()).min(1),
  /** Credits granted to a brand-new account on first seed. */
  starterCredits: z.number().int().nonnegative().default(0),
  /**
   * For testing: everything in the shop costs nothing and asks for no pilot
   * level. The authored prices and levels stay as they are, because they also
   * decide the starter kit (every `price: 0` module) and what bots fit.
   */
  freeShop: z.boolean().optional(),
  /** Credit reward defaults, overridable per gamemode. */
  rewards: z.object({
    perKill: z.number().int().nonnegative(),
    win: z.number().int().nonnegative(),
    loss: z.number().int().nonnegative(),
  }),
  /** Level -> unlocked config ids (ships/modules). */
  unlocks: z.record(z.string(), z.array(z.string())).optional(),
});

export type ProgressionConfig = z.infer<typeof progressionSchema>;

/** What the shop asks for an item: as authored, or nothing at all while `freeShop` is on. */
export function shopTerms(
  configs: Pick<ConfigService, "getAll">,
  item: { price?: number | undefined; requiresLevel?: number | undefined },
): { price: number; requiresLevel: number } {
  if (configs.getAll<ProgressionConfig>("progression").some((p) => p.freeShop)) return { price: 0, requiresLevel: 1 };
  return { price: item.price ?? 0, requiresLevel: item.requiresLevel ?? 1 };
}
