-- ==========================================================
-- 032_roll_cake_serving_sizes.sql
-- Add Roll Cake serving sizes so Rista sales matching
-- distinguishes between whole pack (900 gm) and slice.
-- Grams can be edited anytime in Super Admin -> Flavours -> Serving Sizes.
-- ==========================================================

INSERT INTO br_serving_sizes (brand_id, name, grams_ice_cream, grams_gelato, match_words, sort_order) VALUES
  ('22222222-2222-2222-2222-222222222222', 'Roll Cake 900 gm', 900, 900, 'roll cake 900, 900 gm', 8),
  ('22222222-2222-2222-2222-222222222222', 'Roll Cake Slice',  150, 150, 'roll cake slice, slice', 9)
ON CONFLICT (brand_id, name) DO UPDATE SET
  match_words = EXCLUDED.match_words,
  sort_order = EXCLUDED.sort_order;
