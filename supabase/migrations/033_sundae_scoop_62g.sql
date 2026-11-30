-- =====================================================================
-- 033_sundae_scoop_62g.sql
-- Baskin Robbins: Sundae made to order uses a 62 g scoop (not 95 g).
--
--   * Adds "Sundae Scoop" (62 g) to br_serving_sizes so it can be
--     edited any time on Super Admin > Ice Cream Setup > Scoop & pack grams.
--   * Updates br_line_size() to return 'Sundae Scoop' instead of 'Regular Scoop'
--     for non-prepacked sundaes.
--   * Because br_sales_lines / br_daily_report / br_period_report compute
--     grams dynamically from br_serving_sizes, all previous-day calculations
--     automatically reflect 62 g.
-- =====================================================================

-- 1. Add "Sundae Scoop" to br_serving_sizes (62 g)
INSERT INTO br_serving_sizes (brand_id, name, grams_ice_cream, grams_gelato, match_words, sort_order, is_active) VALUES
  ('22222222-2222-2222-2222-222222222222', 'Sundae Scoop', 62, 62, 'sundae', 10, true)
ON CONFLICT (brand_id, name) DO UPDATE
  SET grams_ice_cream = EXCLUDED.grams_ice_cream,
      grams_gelato    = EXCLUDED.grams_gelato,
      match_words     = EXCLUDED.match_words,
      is_active       = true;

-- 2. Update br_line_size() so sundaes map to 'Sundae Scoop' instead of 'Regular Scoop'
CREATE OR REPLACE FUNCTION public.br_line_size(p_text TEXT) RETURNS TEXT AS $$
DECLARE t TEXT := public.br_norm2(p_text);
BEGIN
  -- Milkshake = one milkshake scoop of the flavour
  IF t LIKE '% milkshake %' OR t LIKE '% shake %' THEN
    RETURN 'Milkshake Scoop';
  END IF;
  -- Waffle with ice cream (a waffle CONE is only the cone: skipped below)
  IF t LIKE '% waffle %' AND t NOT LIKE '% cone %' THEN
    RETURN 'Waffle Scoop';
  END IF;
  -- Sundae made to order (not a prepacked cup) = one sundae scoop (62 g) of the flavour in brackets
  IF t LIKE '% sundae %' AND t NOT LIKE '% cup %' AND t NOT LIKE '% prepack %' THEN
    RETURN 'Sundae Scoop';
  END IF;
  -- Not scooped from the bulk tub
  IF t LIKE '%@%' OR t LIKE '% factory %' OR t LIKE '% sealed %' OR t LIKE '% prepack %'
     OR t LIKE '% pre pack %' OR t LIKE '% cup %' OR t LIKE '% stick %' OR t LIKE '% bar %'
     OR t LIKE '% cake %' OR t LIKE '% slice %' OR t LIKE '% cone %' OR t LIKE '% waffle %'
     OR t LIKE '% brownie %' OR t LIKE '% sprinkle %' OR t LIKE '% water %'
     OR (t LIKE '% chip %' AND t NOT LIKE '% scoop %' AND t NOT LIKE '% ml %')
  THEN
    RETURN 'SKIP';
  END IF;
  IF t LIKE '% small %'   THEN RETURN 'Small Scoop';   END IF;
  IF t LIKE '% double %'  THEN RETURN 'Double Scoop';  END IF;
  IF t LIKE '% regular %' OR t LIKE '% single %' THEN RETURN 'Regular Scoop'; END IF;
  IF t LIKE '% 1000 ml %' OR t LIKE '% 1000ml %' OR t LIKE '% party %' THEN RETURN 'Party Pack'; END IF;
  IF t LIKE '% 700 ml %'  OR t LIKE '% 700ml %'  OR t LIKE '% value %' THEN RETURN 'Value Pack'; END IF;
  IF t LIKE '% 500 ml %'  OR t LIKE '% 500ml %'  OR t LIKE '% family %' THEN RETURN 'Family Pack'; END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE;
