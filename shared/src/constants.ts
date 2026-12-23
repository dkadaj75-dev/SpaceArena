/**
 * Fixed simulation tick rate (Hz) shared by client render-interpolation and
 * server sim. Raised 30 → 60 (2026-08-24) so the room can patch every tick at
 * 16.7 ms — patching faster than the sim ticks is pointless (a patch between
 * ticks carries no fresh state), so the patch cadence the fast-paced combat
 * wants had to come from the sim rate itself. Every sim system integrates by
 * `dt`, so gameplay is rate-independent; the two knobs that were not
 * (NavigationSystem's coast drag, CombatSystem's cycle-timer quantization) were
 * made rate-independent in the same change.
 */
export const SIM_TICK_RATE = 60;

/** Wire protocol version; bump on any breaking message/schema change. */
// 3: PlayerState replicates the authoritative ship up-vector (upX/upY/upZ) —
// older clients cannot reconstruct the full orientation frame from heading/pitch
// (docs/HANDOFF-2026-07-30-FLIGHT-FRAME.md).
// 4: the energy overhaul (2026-08-07, docs/COMBAT-REWORK.md). Energy became
// PER MODULE: `ModuleState` gained energy/energyCapacity and `PlayerState` lost
// energyCur/energyMax outright. An older client would read a ship-wide gauge that no
// longer travels, and a newer one would find no ring data at all.
// 5: cosmetics (shop, 2026-08-08). `PlayerState` replicates the equipped paint
// as `cosmeticId`, and `ShipSnapshot` carries the same field offline. An older
// client would render every hull in its authored colours while the rest of the
// room sees paint, which is exactly the disagreement replication exists to
// prevent.
// 6: clip-fed weapons add the `reloading` module state and replicate each
// module's dynamic rounds-remaining count.
// 7: five fields DELETED from the replicated state — `PlayerState.vx`/`vz`
// (never written by anyone; the client differences positions instead, see the
// note on `PlayerState`), `PlayerState.lastProcessedSeq` (reconciliation is the
// per-client `orderAck`), `PlayerState.connected` (clients filter on `alive`)
// and `AsteroidState.hp` (no rock health bar exists). Colyseus encodes by
// declaration index, so an older client would mis-decode every field after the
// first hole.
// 8: `ArenaState.repairGates`, the moving parts of an arena's repair gates.
export const PROTOCOL_VERSION = 8;
