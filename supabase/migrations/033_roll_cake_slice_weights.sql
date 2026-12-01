-- ==========================================================
-- 033_roll_cake_slice_weights.sql
-- Set Roll Cake Slice to 90 g (Bavarian, Mississippi Mud,
-- Classic Fudge, Red Velvet, Lotus Biscoff) and add
-- Iranian Roll Cake Slice at 80 g.
-- ==========================================================

UPDATE br_serving_sizes
SET grams_ice_cream = 90,
    grams_gelato    = 90
WHERE brand_id = '22222222-2222-2222-2222-222222222222'
  AND name = 'Roll Cake Slice';

INSERT INTO br_serving_sizes (brand_id, name, grams_ice_cream, grams_gelato, match_words, sort_order) VALUES
  ('22222222-2222-2222-2222-222222222222', 'Iranian Roll Cake Slice', 80, 80, 'iranian pista kulfi roll cake slice, iranian slice', 10)
ON CONFLICT (brand_id, name) DO UPDATE SET
  grams_ice_cream = 80,
  grams_gelato    = 80,
  match_words     = EXCLUDED.match_words,
  sort_order      = EXCLUDED.sort_order;
