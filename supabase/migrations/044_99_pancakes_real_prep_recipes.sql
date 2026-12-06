-- =====================================================================
-- 044_99_pancakes_real_prep_recipes.sql
-- Updates 99 Pancakes prep recipes with exact staff-confirmed measurements:
--   - Nutella Cake (500g): 40 g Nutella
--   - Nutella Cake (1 kg): 80 g Nutella
--   - Waffle Batter (1 full batch = 4420 g): Miracle Premix 2000 g, Oil 420 g (+ 2000 ml water)
--   - Pancake / Crepe Batter (1 full batch = 4680 g): Miracle Premix 2000 g, Oil 160 g, Butter 120 g, Milk Tetra 2400 ml
-- Safe to re-run (idempotent).
-- =====================================================================

DO $$
DECLARE
  v_brand    UUID := '11111111-1111-1111-1111-111111111111';
  v_nutella  UUID;
  v_premix   UUID;
  v_oil      UUID;
  v_butter   UUID;
  v_milk     UUID;
  v_waffle   UUID;
  v_pancake  UUID;
BEGIN
  SELECT i.id INTO v_nutella FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'nutella chocolate' LIMIT 1;
  SELECT i.id INTO v_premix  FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'miracle premix' LIMIT 1;
  SELECT i.id INTO v_oil     FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'oil' LIMIT 1;
  SELECT i.id INTO v_butter  FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'butter' LIMIT 1;
  SELECT i.id INTO v_milk    FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'milk tetra' LIMIT 1;
  SELECT i.id INTO v_waffle  FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'waffle batter' LIMIT 1;
  SELECT i.id INTO v_pancake FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'pancake batter' LIMIT 1;

  -- Nutella Pastry comes ready from warehouse (remove from in-store Nutella prep)
  DELETE FROM public.pancake_prep_recipes
  WHERE brand_id = v_brand AND code = 'nutella_pastry';

  -- Nutella Injection (1 piece): 10 g Nutella
  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'nutella_injection', 'Nutella Injection', 'injection', NULL, 0,
    CASE WHEN v_nutella IS NOT NULL
      THEN jsonb_build_array(jsonb_build_object('item_id', v_nutella, 'item_name', 'Nutella Chocolate', 'grams_per_unit', 10))
      ELSE '[]'::jsonb
    END
  )
  ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    unit_label = EXCLUDED.unit_label,
    ingredients = EXCLUDED.ingredients;

  -- Nutella Cake (500g): 40 g Nutella
  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'nutella_cake', 'Nutella Cake (500g)', 'cake', NULL, 0,
    CASE WHEN v_nutella IS NOT NULL
      THEN jsonb_build_array(jsonb_build_object('item_id', v_nutella, 'item_name', 'Nutella Chocolate', 'grams_per_unit', 40))
      ELSE '[]'::jsonb
    END
  )
  ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    ingredients = EXCLUDED.ingredients;

  -- Nutella Cake (1 kg): 80 g Nutella
  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'nutella_cake_1kg', 'Nutella Cake (1 kg)', 'cake', NULL, 0,
    CASE WHEN v_nutella IS NOT NULL
      THEN jsonb_build_array(jsonb_build_object('item_id', v_nutella, 'item_name', 'Nutella Chocolate', 'grams_per_unit', 80))
      ELSE '[]'::jsonb
    END
  )
  ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    ingredients = EXCLUDED.ingredients;

  -- Waffle Batter (1 full batch = 4420 g: 2000 g Premix + 420 g Oil + 2000 ml Water)
  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'waffle_batter', 'Waffle Batter', 'batch', v_waffle, 4420,
    (
      SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('item_id', v_premix, 'item_name', 'Miracle Premix', 'grams_per_unit', 2000) AS x WHERE v_premix IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_oil,    'item_name', 'Oil',            'grams_per_unit', 420)  AS x WHERE v_oil IS NOT NULL
      ) s
    )
  )
  ON CONFLICT (code) DO UPDATE SET
    output_item_id = EXCLUDED.output_item_id,
    output_grams_per_unit = EXCLUDED.output_grams_per_unit,
    ingredients = EXCLUDED.ingredients;

  -- Pancake / Crepe Batter (1 full batch = 4680 g: 2000 g Premix + 160 g Oil + 120 g Butter + 2400 ml Milk Tetra)
  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'pancake_batter', 'Pancake Batter (incl. Crepes)', 'batch', v_pancake, 4680,
    (
      SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('item_id', v_premix, 'item_name', 'Miracle Premix', 'grams_per_unit', 2000) AS x WHERE v_premix IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_oil,    'item_name', 'Oil',            'grams_per_unit', 160)  AS x WHERE v_oil IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_butter, 'item_name', 'Butter',         'grams_per_unit', 120)  AS x WHERE v_butter IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_milk,   'item_name', 'Milk Tetra',     'grams_per_unit', 2400) AS x WHERE v_milk IS NOT NULL
      ) s
    )
  )
  ON CONFLICT (code) DO UPDATE SET
    output_item_id = EXCLUDED.output_item_id,
    output_grams_per_unit = EXCLUDED.output_grams_per_unit,
    ingredients = EXCLUDED.ingredients;
END $$;

-- Update pancake_sales_lines to also auto-ignore Nutella Injections on sale day
-- (deducted when filled into the rack, just like Nutella Cake)
DROP FUNCTION IF EXISTS public.pancake_sales_lines(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.pancake_sales_lines(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  sales_key TEXT,
  item_name TEXT,
  variant TEXT,
  item_type TEXT,
  category TEXT,
  quantity NUMERIC,
  recipe_id UUID,
  recipe_name TEXT,
  serving_size TEXT,
  ingredients JSONB,
  matched_by TEXT
) AS $$
DECLARE v_brand UUID;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;
  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;

  RETURN QUERY
  WITH raw_lines AS (
    SELECT
      lower(trim(dsi.item_name)) || '|' || lower(trim(COALESCE(dsi.variant, ''))) AS sk,
      MAX(dsi.item_name)::TEXT AS item_name,
      MAX(COALESCE(dsi.variant, ''))::TEXT AS variant,
      MAX(COALESCE(dsi.item_type, ''))::TEXT AS item_type,
      MAX(COALESCE(dsi.category, ''))::TEXT AS category,
      SUM(dsi.quantity_sold)::NUMERIC AS qty
    FROM public.daily_sales_items dsi
    JOIN public.daily_sales_summary dss ON dss.id = dsi.sales_summary_id
    WHERE dss.store_id = p_store_id
      AND dss.entry_date >= p_from
      AND dss.entry_date <= p_to
      AND lower(COALESCE(dsi.item_type, '')) <> 'option'
    GROUP BY lower(trim(dsi.item_name)) || '|' || lower(trim(COALESCE(dsi.variant, '')))
  ),
  matched AS (
    SELECT
      rl.*,
      m.recipe_id AS saved_rid,
      m.ignored AS saved_ignored,
      (
        SELECT r.id
        FROM public.pancake_menu_recipes r
        WHERE r.brand_id = v_brand AND r.is_active
          AND (
            r.product_type <> 'Pancake'
            OR (r.serving_size = '12 Pc' AND (rl.sk ~ '12\s*p'))
            OR (r.serving_size = '6 Pc'  AND (rl.sk ~ '6\s*p'))
          )
          AND (
            (r.product_type = 'Waffle' AND rl.sk LIKE '%waffle%')
            OR (r.product_type = 'French Crepe' AND (rl.sk LIKE '%crepe%' OR lower(rl.category) LIKE '%crepe%'))
            OR (r.product_type = 'Pancake' AND (rl.sk LIKE '%pancake%' OR lower(rl.category) LIKE '%pancake%'))
            OR (r.product_type = 'Add-On' AND (lower(rl.item_type) = 'add on' OR lower(rl.category) LIKE '%topping%'))
            OR (r.product_type NOT IN ('Waffle', 'French Crepe', 'Pancake', 'Add-On'))
          )
          AND (
            rl.sk LIKE '%' || lower(r.product_name) || '%'
            OR EXISTS (
              SELECT 1 FROM unnest(string_to_array(r.match_words, ',')) kw
              WHERE trim(kw) <> '' AND rl.sk LIKE '%' || lower(trim(kw)) || '%'
            )
          )
        ORDER BY length(r.product_name) DESC
        LIMIT 1
      ) AS auto_rid,
      (
        rl.sk LIKE '%nutella pastry%'
        OR rl.sk LIKE '%nutella cake%'
        OR rl.sk LIKE '%nutella injection%'
      ) AS auto_ignored
    FROM raw_lines rl
    LEFT JOIN public.pancake_sales_map m ON m.brand_id = v_brand AND m.sales_key = rl.sk
  )
  SELECT
    mt.sk,
    mt.item_name,
    mt.variant,
    mt.item_type,
    mt.category,
    mt.qty,
    CASE WHEN COALESCE(mt.saved_ignored, false) OR (mt.saved_rid IS NULL AND mt.auto_ignored) THEN NULL
         ELSE COALESCE(mt.saved_rid, mt.auto_rid) END AS recipe_id,
    r.product_name,
    r.serving_size,
    COALESCE(r.ingredients, '[]'::jsonb),
    CASE
      WHEN COALESCE(mt.saved_ignored, false) THEN 'ignored'
      WHEN mt.saved_rid IS NOT NULL THEN 'saved'
      WHEN mt.auto_ignored THEN 'ignored'
      WHEN mt.auto_rid IS NOT NULL THEN 'auto'
      ELSE 'none'
    END::TEXT AS matched_by
  FROM matched mt
  LEFT JOIN public.pancake_menu_recipes r ON r.id = (
    CASE WHEN COALESCE(mt.saved_ignored, false) OR (mt.saved_rid IS NULL AND mt.auto_ignored) THEN NULL
         ELSE COALESCE(mt.saved_rid, mt.auto_rid) END
  )
  ORDER BY
    CASE
      WHEN COALESCE(mt.saved_ignored, false) OR (mt.saved_rid IS NULL AND mt.auto_ignored) THEN 3
      WHEN COALESCE(mt.saved_rid, mt.auto_rid) IS NULL THEN 0
      ELSE 1
    END,
    mt.qty DESC,
    mt.item_name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
