-- ==========================================================
-- 035_roll_cake_costs.sql
-- Set per-roll cost (rate, incl. tax) for each Roll Cake flavour.
-- ==========================================================

UPDATE items SET rate = 646.54 WHERE code = 'RC-001'; -- Bavarian Knight Roll Cake (900g)
UPDATE items SET rate = 646.54 WHERE code = 'RC-002'; -- Classic Fudge Roll Cake (900g)
UPDATE items SET rate = 693.45 WHERE code = 'RC-003'; -- Iranian Pista Kulfi Roll Cake (637g)
UPDATE items SET rate = 693.45 WHERE code = 'RC-004'; -- Lotus Biscoff Roll Cake (900g)
UPDATE items SET rate = 646.54 WHERE code = 'RC-005'; -- Mississippi Mud Roll Cake (900g)
UPDATE items SET rate = 646.54 WHERE code = 'RC-006'; -- Red Velvet Roll Cake (900g)
