-- ==========================================================
-- 031_roll_cake_flavours.sql
-- Add Roll Cake category and 6 flavours for daily weight tracking.
-- Packed roll cake = 900 g, open roll cake tray tare = 310 g.
-- Safe to run more than once.
-- ==========================================================

INSERT INTO item_categories (id, brand_id, name, sort_order, is_flavour) VALUES
  ('cf000000-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'Roll Cake', 5, true)
ON CONFLICT (id) DO UPDATE SET is_flavour = true, sort_order = 5;

ALTER TABLE items ADD COLUMN IF NOT EXISTS rista_names TEXT NOT NULL DEFAULT '';

INSERT INTO items (category_id, code, name, sub_category, is_new, uom, purchase_unit_name, purchase_unit_qty, is_daily_tracked, is_active, tare_grams, full_box_grams, rista_names)
SELECT
  'cf000000-0000-0000-0000-000000000005'::uuid,
  v.code,
  v.name,
  'Roll Cake',
  false,
  'grams',
  'Box',
  1,
  true,
  true,
  310,
  900,
  v.rista_names
FROM (VALUES
  ('RC-001', 'Bavarian Knight Roll Cake', 'Bavarian Knight Roll Cake Slice, Bavarian Knight Roll Cake 900 gm'),
  ('RC-002', 'Classic Fudge Roll Cake', 'Classic Fudge Roll Cake Slice, Classic Fudge Roll Cake 900 gm'),
  ('RC-003', 'Iranian Pista Kulfi Roll Cake', 'Iranian Pista Kulfi Roll Cake Slice, Iranian Pista Kulfi Roll Cake 900 gm'),
  ('RC-004', 'Lotus Biscoff Roll Cake', 'Lotus Biscoff Roll Cake Slice, Lotus Biscoff Roll Cake 900 gm'),
  ('RC-005', 'Mississippi Mud Roll Cake', 'Mississippi Mud Roll Cake Slice, Mississippi Mud Roll Cake  900 gm, Mississippi Mud Roll Cake 900 gm'),
  ('RC-006', 'Red Velvet Roll Cake', 'Red Velvet Roll Cake Slice, Red Velvet Roll Cake 900 gm')
) AS v(code, name, rista_names)
ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET
  name = EXCLUDED.name,
  tare_grams = 310,
  full_box_grams = 900,
  is_active = true,
  is_daily_tracked = true,
  rista_names = EXCLUDED.rista_names;
