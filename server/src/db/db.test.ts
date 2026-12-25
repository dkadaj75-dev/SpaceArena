import { describe, expect, it } from "vitest";
import { openDatabase, runMigrations, type Db } from "./index.js";

describe("migrations", () => {
  it("applies all migrations on a fresh in-memory DB and records them", () => {
    const db = openDatabase(":memory:");
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => (r as { name: string }).name),
    );
    for (const t of ["users", "profiles", "owned_modules", "fittings", "user_configs", "match_results", "sessions", "migrations"]) {
      expect(tables.has(t)).toBe(true);
    }
    const applied = db.prepare("SELECT COUNT(*) AS n FROM migrations").get() as { n: number };
    expect(applied.n).toBeGreaterThanOrEqual(1);
  });

  it("is idempotent — a second run applies nothing new", () => {
    const db = openDatabase(":memory:") as Db;
    const first = (db.prepare("SELECT COUNT(*) AS n FROM migrations").get() as { n: number }).n;
    runMigrations(db);
    const second = (db.prepare("SELECT COUNT(*) AS n FROM migrations").get() as { n: number }).n;
    expect(second).toBe(first);
  });

  it("gives back what was spent on ship upgrade tracks, and drops them", () => {
    const db = openDatabase(":memory:") as Db;
    // Back to the day before: the table as it was, with this migration still to come.
    db.exec(`
      DELETE FROM migrations WHERE name = '008-refund-ship-upgrades.sql';
      CREATE TABLE ship_upgrades (user_id TEXT, ship_id TEXT, hull_lvl INTEGER, engine_lvl INTEGER, energy_lvl INTEGER);
      INSERT INTO users (id, created_at) VALUES ('spender', 0), ('saver', 0);
      INSERT INTO profiles (user_id, display_name, level, xp, credits) VALUES ('spender', 'a', 1, 0, 50), ('saver', 'b', 1, 0, 70);
      INSERT INTO ship_upgrades VALUES ('spender', 'ship.interceptor', 5, 2, 1), ('spender', 'ship.brawler', 0, 3, 0);
    `);
    runMigrations(db);
    const credits = db.prepare("SELECT user_id, credits FROM profiles ORDER BY user_id").all();
    expect(credits).toEqual([{ user_id: "saver", credits: 70 }, { user_id: "spender", credits: 50 + 3000 + 200 + 700 }]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ship_upgrades'").get()).toBeUndefined();
  });
});
