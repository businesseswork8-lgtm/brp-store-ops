-- =====================================================================
-- 049_br_complete_sticks_catalog.sql
-- Adds the remaining Baskin Robbins Sticks & Bars sold on Rista POS
-- (Mississippi Mud, Hazelnut Rocher, Dubai Chocolate, Mango Mania,
-- Cotton Candy) for all active BR stores so they appear in Stock Inward,
-- Live Store Audit, POS auto-deduction, and Stock Value.
-- Safe to run multiple times (idempotent).
-- =====================================================================

INSERT INTO public.br_nonbulk_stock (
  store_id, category_group, sub_category, item_name, flavour,
  unit, pack_size, quantity, baseline_date, tjuk_price, include_in_value, notes, sort_order
)
SELECT
  s.id,
  v.category_group,
  v.sub_category,
  v.item_name,
  v.flavour,
  v.unit,
  v.pack_size,
  0,
  '2026-12-06'::date,
  v.tjuk_price,
  true,
  v.notes,
  v.sort_order
FROM public.stores s
CROSS JOIN (
  VALUES
    ('Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Mississippi Mud', 'pcs', 1, 55.00, 'Per stick (editable)', 73),
    ('Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Hazelnut Rocher', 'pcs', 1, 55.00, 'Per stick (editable)', 74),
    ('Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Dubai Chocolate', 'pcs', 1, 61.75, 'Per stick (editable)', 75),
    ('Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Mango Mania', 'pcs', 1, 36.00, 'Per stick (editable)', 76),
    ('Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Cotton Candy', 'pcs', 1, 52.00, 'Per stick (editable)', 77)
) AS v(category_group, sub_category, item_name, flavour, unit, pack_size, tjuk_price, notes, sort_order)
WHERE s.brand_id = '22222222-2222-2222-2222-222222222222'
ON CONFLICT (store_id, sub_category, item_name, flavour) DO NOTHING;
