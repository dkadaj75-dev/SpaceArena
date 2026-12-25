-- Ship upgrade tracks deleted (2026-12-25). Hull, engine and power are MODULES,
-- each in its own category: the track levels bought the same three stats a second
-- time, on a screen of their own.
--
-- What a pilot spent comes back as credits, to buy those modules with. A level is
-- a count of purchases and the track prices were 0, 200, 500, 900 and 1400, so N
-- levels cost the first N of them together.
WITH spent(level, credits) AS (VALUES (0, 0), (1, 0), (2, 200), (3, 700), (4, 1600), (5, 3000))
UPDATE profiles SET credits = credits + (
  SELECT COALESCE(SUM(hull.credits + engine.credits + energy.credits), 0)
  FROM ship_upgrades AS bought
  JOIN spent AS hull ON hull.level = bought.hull_lvl
  JOIN spent AS engine ON engine.level = bought.engine_lvl
  JOIN spent AS energy ON energy.level = bought.energy_lvl
  WHERE bought.user_id = profiles.user_id
);
DROP TABLE ship_upgrades;
