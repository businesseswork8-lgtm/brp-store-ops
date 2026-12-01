-- ==========================================================
-- 036_fix_roll_cake_serving_sizes.sql
-- Ensure Roll Cake 900 gm (900g) and Roll Cake Slice (90g)
-- exist in br_serving_sizes.
-- ==========================================================

INSERT INTO br_serving_sizes (brand_id, name, grams_ice_cream, grams_gelato, match_words, sort_order) VALUES
  ('22222222-2222-2222-2222-222222222222', 'Roll Cake 900 gm', 900, 900, 'roll cake 900, 900 gm', 8),
  ('22222222-2222-2222-2222-222222222222', 'Roll Cake Slice',  90,  90,  'roll cake slice, slice', 9)
ON CONFLICT (brand_id, name) DO UPDATE SET
  grams_ice_cream = EXCLUDED.grams_ice_cream,
  grams_gelato    = EXCLUDED.grams_gelato,
  match_words     = EXCLUDED.match_words,
  sort_order      = EXCLUDED.sort_order;
