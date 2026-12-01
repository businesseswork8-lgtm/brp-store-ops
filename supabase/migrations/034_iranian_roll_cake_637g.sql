-- ==========================================================
-- 034_iranian_roll_cake_637g.sql
-- Set Iranian Pista Kulfi Roll Cake packed weight to 637 g
-- (all other roll cakes remain 900 g).
-- ==========================================================

UPDATE items
SET full_box_grams = 637,
    rista_names    = ARRAY['Iranian Pista Kulfi Roll Cake Slice', 'Iranian Pista Kulfi Roll Cake 637 gm', 'Iranian Pista Kulfi Roll Cake 900 gm']
WHERE code = 'RC-003';

INSERT INTO br_serving_sizes (brand_id, name, grams_ice_cream, grams_gelato, match_words, sort_order) VALUES
  ('22222222-2222-2222-2222-222222222222', 'Iranian Roll Cake 637 gm', 637, 637, 'iranian pista kulfi roll cake 637, 637 gm', 11)
ON CONFLICT (brand_id, name) DO UPDATE SET
  grams_ice_cream = 637,
  grams_gelato    = 637,
  match_words     = EXCLUDED.match_words,
  sort_order      = EXCLUDED.sort_order;
