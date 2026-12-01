-- ==========================================================
-- 037_premap_roll_cake_rista.sql
-- Pre-map all Roll Cake Rista item names to their flavour
-- and serving size in br_sales_map so they are matched
-- immediately without waiting for sales uploads.
-- ==========================================================

WITH mappings(sales_key, item_code, size_name) AS (
  VALUES
    ('Bavarian Knight Roll Cake Slice',     'RC-001', 'Roll Cake Slice'),
    ('Bavarian Knight Roll Cake 900 gm',    'RC-001', 'Roll Cake 900 gm'),
    ('Classic Fudge Roll Cake Slice',       'RC-002', 'Roll Cake Slice'),
    ('Classic Fudge Roll Cake 900 gm',      'RC-002', 'Roll Cake 900 gm'),
    ('Iranian Pista Kulfi Roll Cake Slice', 'RC-003', 'Iranian Roll Cake Slice'),
    ('Iranian Pista Kulfi Roll Cake 637 gm','RC-003', 'Iranian Roll Cake 637 gm'),
    ('Lotus Biscoff Roll Cake Slice',       'RC-004', 'Roll Cake Slice'),
    ('Lotus Biscoff Roll Cake 900 gm',      'RC-004', 'Roll Cake 900 gm'),
    ('Mississippi Mud Roll Cake Slice',     'RC-005', 'Roll Cake Slice'),
    ('Mississippi Mud Roll Cake  900 gm',   'RC-005', 'Roll Cake 900 gm'),
    ('Mississippi Mud Roll Cake 900 gm',    'RC-005', 'Roll Cake 900 gm'),
    ('Red Velvet Roll Cake Slice',          'RC-006', 'Roll Cake Slice'),
    ('Red Velvet Roll Cake 900 gm',         'RC-006', 'Roll Cake 900 gm')
)
INSERT INTO br_sales_map (brand_id, sales_key, item_id, size_id, ignored)
SELECT
  '22222222-2222-2222-2222-222222222222'::uuid,
  m.sales_key,
  i.id,
  z.id,
  false
FROM mappings m
JOIN items i ON i.code = m.item_code
JOIN br_serving_sizes z ON z.brand_id = '22222222-2222-2222-2222-222222222222' AND z.name = m.size_name
ON CONFLICT (brand_id, sales_key) DO UPDATE SET
  item_id = EXCLUDED.item_id,
  size_id = EXCLUDED.size_id,
  ignored = false;
