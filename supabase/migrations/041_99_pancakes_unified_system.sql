-- =====================================================================
-- 041_99_pancakes_unified_system.sql
-- Unified 99 Pancakes Stock System (mirrors Baskin Robbins architecture):
--   1. Per-item allowance % & daily floor (g)
--   2. Zeroes placeholder prep recipe grams until staff provide real values
--   3. Opening & Closing counts table (pancake_stock_counts)
--   4. Menu recipes table (pancake_menu_recipes) seeded from Gramage & Recipe Excel
--   5. Rista Sales By Items mapping table (pancake_sales_map)
--   6. RPCs: pancake_sales_lines & pancake_period_report
-- Safe to re-run (idempotent). Zero impact on Baskin Robbins.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Set default allowance % and daily floor (g) on 99 Pancakes tracked items
-- ---------------------------------------------------------------------
UPDATE public.items i
SET
  allowance_percent = CASE ic.name
    WHEN 'Spreads & Chocolates' THEN 5
    WHEN 'Syrups & Compotes'    THEN 5
    WHEN 'Toppings & Garnishes' THEN 3
    WHEN 'Prepared Batters'     THEN 5
    WHEN 'Base & Dairy'         THEN 2
    ELSE COALESCE(i.allowance_percent, 5)
  END,
  tasting_allowance_grams = CASE ic.name
    WHEN 'Spreads & Chocolates' THEN 15
    WHEN 'Syrups & Compotes'    THEN 10
    WHEN 'Toppings & Garnishes' THEN 5
    WHEN 'Prepared Batters'     THEN 30
    WHEN 'Base & Dairy'         THEN 10
    ELSE COALESCE(i.tasting_allowance_grams, 15)
  END
FROM public.item_categories ic
WHERE i.category_id = ic.id
  AND ic.brand_id = '11111111-1111-1111-1111-111111111111'
  AND i.count_frequency = 'daily';

-- ---------------------------------------------------------------------
-- 2. Clear placeholder prep recipe grams to 0 (no fake numbers)
-- ---------------------------------------------------------------------
UPDATE public.pancake_prep_recipes
SET output_grams_per_unit = 0,
    ingredients = (
      SELECT COALESCE(jsonb_agg(
        jsonb_set(elem, '{grams_per_unit}', '0'::jsonb)
      ), '[]'::jsonb)
      FROM jsonb_array_elements(ingredients) AS elem
    )
WHERE brand_id = '11111111-1111-1111-1111-111111111111'
  AND (
    (code = 'nutella_pastry' AND (ingredients->0->>'grams_per_unit')::numeric = 30)
    OR (code = 'nutella_cake' AND (ingredients->0->>'grams_per_unit')::numeric = 100)
    OR (code = 'waffle_batter' AND output_grams_per_unit = 2000)
    OR (code = 'pancake_batter' AND output_grams_per_unit = 2200)
  );

-- ---------------------------------------------------------------------
-- 3. Opening & Closing stock counts table (mirrors br_flavour_counts)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pancake_stock_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  count_date DATE NOT NULL,
  session TEXT NOT NULL CHECK (session IN ('opening', 'closing')),
  unopened_boxes INTEGER NOT NULL DEFAULT 0 CHECK (unopened_boxes >= 0),
  open_net NUMERIC NOT NULL DEFAULT 0 CHECK (open_net >= 0),
  quantity NUMERIC NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  staff_member_id UUID REFERENCES public.staff_members(id) ON DELETE SET NULL,
  submitted_by_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, item_id, count_date, session)
);

CREATE INDEX IF NOT EXISTS pancake_stock_counts_lookup
  ON public.pancake_stock_counts(store_id, count_date DESC, session);

ALTER TABLE public.pancake_stock_counts ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_pancake_stock_counts_updated_at ON public.pancake_stock_counts;
CREATE TRIGGER update_pancake_stock_counts_updated_at BEFORE UPDATE ON public.pancake_stock_counts
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS "View pancake stock counts" ON public.pancake_stock_counts;
CREATE POLICY "View pancake stock counts" ON public.pancake_stock_counts FOR SELECT
  USING (public.is_super_admin() OR public.is_admin() OR public.has_store_access(store_id));

DROP POLICY IF EXISTS "Store writes pancake stock counts" ON public.pancake_stock_counts;
CREATE POLICY "Store writes pancake stock counts" ON public.pancake_stock_counts FOR ALL
  USING (public.store_can_write(store_id, count_date))
  WITH CHECK (public.store_can_write(store_id, count_date));

DROP POLICY IF EXISTS "Editors manage pancake stock counts" ON public.pancake_stock_counts;
CREATE POLICY "Editors manage pancake stock counts" ON public.pancake_stock_counts FOR ALL
  USING (public.is_editor()) WITH CHECK (public.is_editor());

-- ---------------------------------------------------------------------
-- 4. Menu Item Recipes (from Gramage & Recipe Excel + Crepes + Milkshakes/Add-ons)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pancake_menu_recipes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  product_type TEXT NOT NULL, -- 'Pancake' | 'Waffle' | 'French Crepe' | 'Milkshake' | 'Add-On'
  product_name TEXT NOT NULL,
  serving_size TEXT NOT NULL DEFAULT '1 Pc', -- '12 Pc' | '6 Pc' | '1 Pc'
  match_words TEXT NOT NULL DEFAULT '',      -- comma-separated extra Rista keywords
  ingredients JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ item_id, item_name, grams }]
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, product_type, product_name, serving_size)
);

ALTER TABLE public.pancake_menu_recipes ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_pancake_menu_recipes_updated_at ON public.pancake_menu_recipes;
CREATE TRIGGER update_pancake_menu_recipes_updated_at BEFORE UPDATE ON public.pancake_menu_recipes
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS "View pancake menu recipes" ON public.pancake_menu_recipes;
CREATE POLICY "View pancake menu recipes" ON public.pancake_menu_recipes FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Editors manage pancake menu recipes" ON public.pancake_menu_recipes;
CREATE POLICY "Editors manage pancake menu recipes" ON public.pancake_menu_recipes FOR ALL
  USING (public.is_editor()) WITH CHECK (public.is_editor());

-- Seed all 50 menu recipes (complete food ingredients — both tracked and untracked)
DO $$
DECLARE
  v_brand UUID := '11111111-1111-1111-1111-111111111111';
  rec RECORD;
  v_ings JSONB;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('Pancake', 'Brownie Brittle Pancakes', '12 Pc', 'brownie brittle pancakes', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Brownie Brittle Chips","g":20},{"n":"Almond Flakes","g":7},{"n":"Milk Chocolate","g":30}]'),
      ('Pancake', 'Kit Kat Pancakes', '12 Pc', 'kitkat,kit kat', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Dark Chocolate","g":20},{"n":"KitKat Bites","g":15}]'),
      ('Pancake', 'Lotus Biscoff Pancakes', '12 Pc', 'biscoff', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Whip Cream","g":20},{"n":"Biscoff Spread","g":25}]'),
      ('Pancake', 'Chocolate Lovely', '12 Pc', 'chocolate lovely', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Brownie Slab","g":20},{"n":"Dark Chocolate","g":30},{"n":"Nutella Chocolate","g":10},{"n":"White Chocolate Filling","g":10},{"n":"Caramel balls","g":10},{"n":"Choco Chips","g":5},{"n":"Rice crispies","g":3}]'),
      ('Pancake', 'Red Velvet', '12 Pc', 'red velvet', '[{"n":"Red Velvet Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Cream Cheese","g":30},{"n":"Cheese cake crumble","g":20},{"n":"Red Velvet Cookies","g":20},{"n":"White Chocolate Filling","g":30}]'),
      ('Pancake', 'Crunchy Bubblegum', '12 Pc', 'crunchy bubblegum', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Crunchy Bubblegum","g":35},{"n":"Oreo","g":3}]'),
      ('Pancake', 'Rainbow', '12 Pc', 'rainbow', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Whip Cream","g":30},{"n":"Dark Chocolate","g":20},{"n":"Fruit Pebbles","g":10},{"n":"Gems","g":10},{"n":"Rainbow Sprinklers","g":5}]'),
      ('Pancake', 'Milky Mania', '12 Pc', 'milky mania', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Milk Chocolate","g":50}]'),
      ('Pancake', 'Almond Licious Pancake', '12 Pc', 'almond licious pancake', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Almond Chocolate","g":30},{"n":"Almond Flakes","g":5}]'),
      ('Pancake', 'Churros Pancakes', '12 Pc', 'churros pancakes', '[{"n":"Pancake Batter","g":110},{"n":"Cinnamon Icing Sugar","g":15},{"n":"Milk Chocolate","g":50}]'),
      ('Pancake', 'Dark Chocolate Pancakes', '12 Pc', 'dark chocolate pancakes', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Dark Chocolate","g":50}]'),
      ('Pancake', 'Maple Lady', '12 Pc', 'maple lady', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Maple Syrup","g":30},{"n":"Butter","g":10}]'),
      ('Pancake', 'Chocolate Bonaffee', '12 Pc', 'chocolate bonaffee,banoffee', '[{"n":"Pancake Batter","g":110},{"n":"Caramel Sauce","g":20},{"n":"Vanilla Cream Mix","g":30},{"n":"Banana","g":75},{"n":"Chip Sprinklers Dark","g":1.5},{"n":"Chip Sprinklers White","g":1.5},{"n":"Icing Sugar","g":1}]'),
      ('Pancake', 'Hola Nutella', '12 Pc', 'holla nutella,hola nutella', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Nutella Chocolate","g":50}]'),
      ('Pancake', 'Red Riding Hood', '12 Pc', 'red riding hood', '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Whip Cream","g":25},{"n":"Strawberry Compote","g":25},{"n":"Nutella Chocolate","g":30},{"n":"Rice Crispies","g":3}]'),
      ('Pancake', 'Kunafa Pancake', '12 Pc', 'kunafa pancake', '[{"n":"Pancake Batter","g":110},{"n":"Milk Chocolate","g":25},{"n":"Pistachio Spread","g":20},{"n":"Kunafa Vermicelli","g":10},{"n":"Icing Sugar","g":1}]'),
      ('Pancake', 'Brownie Brittle Pancakes', '6 Pc', 'brownie brittle pancakes', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Brownie Brittle Chips","g":10},{"n":"Almond Flakes","g":3.5},{"n":"Milk Chocolate","g":15}]'),
      ('Pancake', 'Kit Kat Pancakes', '6 Pc', 'kitkat,kit kat', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Dark Chocolate","g":10},{"n":"KitKat Bites","g":7.5}]'),
      ('Pancake', 'Lotus Biscoff Pancakes', '6 Pc', 'biscoff', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Whip Cream","g":10},{"n":"Biscoff Spread","g":12.5}]'),
      ('Pancake', 'Chocolate Lovely', '6 Pc', 'chocolate lovely', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Brownie Slab","g":10},{"n":"Dark Chocolate","g":15},{"n":"Nutella Chocolate","g":5},{"n":"White Chocolate Filling","g":5},{"n":"Caramel balls","g":5},{"n":"Choco Chips","g":2.5},{"n":"Rice crispies","g":1.5}]'),
      ('Pancake', 'Red Velvet', '6 Pc', 'red velvet', '[{"n":"Red Velvet Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Cream Cheese","g":15},{"n":"Cheese cake crumble","g":10},{"n":"Red Velvet Cookies","g":10},{"n":"White Chocolate Filling","g":15}]'),
      ('Pancake', 'Crunchy Bubblegum', '6 Pc', 'crunchy bubblegum', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Crunchy Bubblegum","g":17.5},{"n":"Oreo","g":1.5}]'),
      ('Pancake', 'Rainbow', '6 Pc', 'rainbow', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Whip Cream","g":15},{"n":"Dark Chocolate","g":10},{"n":"Fruit Pebbles","g":5},{"n":"Gems","g":5},{"n":"Rainbow Sprinklers","g":2.5}]'),
      ('Pancake', 'Milky Mania', '6 Pc', 'milky mania', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Milk Chocolate","g":25}]'),
      ('Pancake', 'Almond Licious Pancake', '6 Pc', 'almond licious pancake', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Almond Chocolate","g":15},{"n":"Almond Flakes","g":2.5}]'),
      ('Pancake', 'Churros Pancakes', '6 Pc', 'churros pancakes', '[{"n":"Pancake Batter","g":55},{"n":"Cinnamon Icing Sugar","g":7.5},{"n":"Milk Chocolate","g":25}]'),
      ('Pancake', 'Dark Chocolate Pancakes', '6 Pc', 'dark chocolate pancakes', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Dark Chocolate","g":25}]'),
      ('Pancake', 'Maple Lady', '6 Pc', 'maple lady', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Maple Syrup","g":15},{"n":"Butter","g":5}]'),
      ('Pancake', 'Chocolate Bonaffee', '6 Pc', 'chocolate bonaffee,banoffee', '[{"n":"Pancake Batter","g":55},{"n":"Milk Chocolate","g":12.5},{"n":"Caramel Sauce","g":10},{"n":"Vanilla Cream Mix","g":15},{"n":"Banana","g":37.5},{"n":"Chip Sprinklers Dark","g":0.75},{"n":"Chip Sprinklers White","g":0.75},{"n":"Icing Sugar","g":0.5}]'),
      ('Pancake', 'Hola Nutella', '6 Pc', 'holla nutella,hola nutella', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Nutella Chocolate","g":25}]'),
      ('Pancake', 'Red Riding Hood', '6 Pc', 'red riding hood', '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Whip Cream","g":12.5},{"n":"Strawberry Compote","g":12.5},{"n":"Nutella Chocolate","g":15},{"n":"Rice Crispies","g":1.5}]'),
      ('Pancake', 'Kunafa Pancake', '6 Pc', 'kunafa pancake', '[{"n":"Pancake Batter","g":55},{"n":"Milk Chocolate","g":12.5},{"n":"Pistachio Spread","g":10},{"n":"Kunafa Vermicelli","g":5},{"n":"Icing Sugar","g":0.5}]'),
      ('Waffle', 'Biscoff Waffle', '1 Pc', 'biscoff waffle', '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Dark Chocolate","g":35}]'),
      ('Waffle', 'XOXO Waffle', '1 Pc', 'xoxo waffle', '[{"n":"Waffle Batter","g":37.5},{"n":"Dark Chocolate","g":10},{"n":"Nutella Chocolate","g":10},{"n":"White Chocolate Filling","g":7.5},{"n":"Dark Rice Crispy","g":1},{"n":"Icing Sugar","g":1.25}]'),
      ('Waffle', 'Bubblegum Oreo Waffle', '1 Pc', 'bubblegum oreo,bubble gum', '[{"n":"Waffle Batter","g":37.5},{"n":"Crunchy Bubble Gum","g":15},{"n":"Oreo Crushed","g":1},{"n":"Icing Sugar","g":1.25}]'),
      ('Waffle', 'Chocolate Heaven Waffle', '1 Pc', 'chocolate heaven waffle', '[{"n":"Waffle Batter","g":37.5},{"n":"Dark Chocolate","g":15},{"n":"Icing Sugar","g":1.25}]'),
      ('Waffle', 'Kit Kat Waffle', '1 Pc', 'kit kat waffle,kitkat waffle', '[{"n":"Waffle Batter","g":37.5},{"n":"Icing Sugar","g":0.1},{"n":"Dark Chocolate","g":25},{"n":"KitKat Bites","g":7.5}]'),
      ('Waffle', 'Naughty Nutella Waffle', '1 Pc', 'naughty nutella waffle', '[{"n":"Waffle Batter","g":37.5},{"n":"Nutella Chocolate","g":15},{"n":"Icing Sugar","g":1.25}]'),
      ('Waffle', 'Almond Affair Waffle', '1 Pc', 'almond affair waffle', '[{"n":"Waffle Batter","g":37.5},{"n":"Almond Chocolate","g":15},{"n":"Almond Flakes","g":1},{"n":"Icing Sugar","g":1.25}]'),
      ('Waffle', 'Milky Way Waffle', '1 Pc', 'milky way waffle', '[{"n":"Waffle Batter","g":37.5},{"n":"Milk Chocolate","g":17.5},{"n":"Icing Sugar","g":1.25}]'),
      ('Waffle', 'Cheesy Strawberry Waffle', '1 Pc', 'cheesy strawberry waffle', '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Cream Cheese","g":25},{"n":"Strawberry Compote","g":15}]'),
      ('Waffle', 'Rainbow Waffle', '1 Pc', 'rainbow waffle', '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Whip Cream","g":15},{"n":"Dark Chocolate","g":25},{"n":"Gems","g":10},{"n":"Fruit Pebbles","g":10},{"n":"Rainbow Sprinklers","g":1}]'),
      ('Waffle', 'Red Velvet Waffle', '1 Pc', 'red velvet waffle', '[{"n":"Red Velvet Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Cream Cheese","g":25},{"n":"Red Velvet Cookies","g":10},{"n":"Cheese cake crumble","g":5},{"n":"White Chocolate Filling","g":20}]'),
      ('Waffle', 'Lotus Biscoff Waffle', '1 Pc', 'lotus biscoff waffle', '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Whip Cream","g":20},{"n":"Biscoff Spread","g":25}]'),
      ('Waffle', 'Magic Magic Waffle', '1 Pc', 'magic magic waffle', '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Maple Syrup","g":2},{"n":"Butter","g":3}]'),
      ('Waffle', 'Kunafa Waffle', '1 Pc', 'kunafa waffle', '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Milk Chocolate","g":22.5},{"n":"Pistachio Spread","g":22.5},{"n":"Kunafa Vermicelli","g":5}]'),
      ('French Crepe', 'Caramel Bonaffee', '1 Pc', 'caramel bonaffee,caramel banoffee', '[{"n":"Pancake Batter","g":145},{"n":"Banana","g":1},{"n":"Caramel Sauce","g":25},{"n":"Icing sugar","g":1},{"n":"Caramel balls","g":10}]'),
      ('French Crepe', 'Indulge in Chocolate', '1 Pc', 'indulge in chocolate', '[{"n":"Pancake Batter","g":145},{"n":"Brownie Slab","g":20},{"n":"Dark Chocolate","g":40},{"n":"Icing sugar","g":1},{"n":"Choco Chips","g":10},{"n":"Almond Flakes","g":10}]'),
      ('French Crepe', 'Nutella Forever', '1 Pc', 'nutella forever', '[{"n":"Pancake Batter","g":145},{"n":"Nutella Chocolate","g":45},{"n":"Icing sugar","g":1}]'),
      ('French Crepe', 'Very Very Strawberry', '1 Pc', 'very very strawberry', '[{"n":"Pancake Batter","g":145},{"n":"Nutella Chocolate","g":20},{"n":"Strawberry Compote","g":40},{"n":"Icing sugar","g":1}]')
    ) AS t(ptype, pname, sz, kw, raw_ings)
  LOOP
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'item_id', i.id,
        'item_name', COALESCE(i.name, e->>'n'),
        'grams', (e->>'g')::numeric
      )
    ), '[]'::jsonb) INTO v_ings
    FROM jsonb_array_elements(rec.raw_ings::jsonb) e
    LEFT JOIN (
      SELECT i2.id, i2.name
      FROM public.items i2
      JOIN public.item_categories ic ON ic.id = i2.category_id AND ic.brand_id = v_brand
      WHERE i2.is_active
    ) i ON lower(trim(i.name)) = lower(trim(e->>'n'));

    INSERT INTO public.pancake_menu_recipes (brand_id, product_type, product_name, serving_size, match_words, ingredients)
    VALUES (v_brand, rec.ptype, rec.pname, rec.sz, rec.kw, v_ings)
    ON CONFLICT (brand_id, product_type, product_name, serving_size)
    DO UPDATE SET ingredients = EXCLUDED.ingredients, match_words = EXCLUDED.match_words;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 5. Rista Sales Map (mirrors br_sales_map)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pancake_sales_map (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  sales_key TEXT NOT NULL,
  recipe_id UUID REFERENCES public.pancake_menu_recipes(id) ON DELETE SET NULL,
  ignored BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, sales_key)
);

ALTER TABLE public.pancake_sales_map ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_pancake_sales_map_updated_at ON public.pancake_sales_map;
CREATE TRIGGER update_pancake_sales_map_updated_at BEFORE UPDATE ON public.pancake_sales_map
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS "View pancake sales map" ON public.pancake_sales_map;
CREATE POLICY "View pancake sales map" ON public.pancake_sales_map FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Editors manage pancake sales map" ON public.pancake_sales_map;
CREATE POLICY "Editors manage pancake sales map" ON public.pancake_sales_map FOR ALL
  USING (public.is_editor()) WITH CHECK (public.is_editor());

-- ---------------------------------------------------------------------
-- 6. RPC: pancake_sales_lines (matches Rista Sales By Items -> Menu Recipes)
-- ---------------------------------------------------------------------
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
            -- Serving size check for Pancakes (12 pc vs 6 pc)
            r.product_type <> 'Pancake'
            OR (r.serving_size = '12 Pc' AND (rl.sk ~ '12\s*p'))
            OR (r.serving_size = '6 Pc'  AND (rl.sk ~ '6\s*p'))
          )
          AND (
            -- Product type hint check
            (r.product_type = 'Waffle' AND rl.sk LIKE '%waffle%')
            OR (r.product_type = 'French Crepe' AND (rl.sk LIKE '%crepe%' OR lower(rl.category) LIKE '%crepe%'))
            OR (r.product_type = 'Pancake' AND (rl.sk LIKE '%pancake%' OR lower(rl.category) LIKE '%pancake%'))
            OR (r.product_type NOT IN ('Waffle', 'French Crepe', 'Pancake'))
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
      -- Auto-ignore Nutella Cake & Nutella Pastry so Nutella is only deducted on prep day
      (rl.sk LIKE '%nutella pastry%' OR rl.sk LIKE '%nutella cake%') AS auto_ignored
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

-- ---------------------------------------------------------------------
-- 7. RPC: pancake_period_report (mirrors br_period_report)
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.pancake_period_report(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.pancake_period_report(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  item_id UUID,
  item_name TEXT,
  category_name TEXT,
  uom TEXT,
  full_box_grams NUMERIC,
  opening NUMERIC,
  opening_date DATE,
  received NUMERIC,
  prep_in NUMERIC,
  prep_out NUMERIC,
  closing NUMERIC,
  closing_date DATE,
  used NUMERIC,
  sold NUMERIC,
  wasted NUMERIC,
  expected_closing NUMERIC,
  gap NUMERIC,
  allowance NUMERIC,
  allowance_percent NUMERIC,
  status TEXT
) AS $$
DECLARE
  v_brand UUID;
  v_days INTEGER := GREATEST(1, (p_to - p_from) + 1);
  v_has_sales BOOLEAN := false;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;
  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;

  SELECT EXISTS (
    SELECT 1 FROM public.daily_sales_summary dss
    WHERE dss.store_id = p_store_id AND dss.entry_date >= p_from AND dss.entry_date <= p_to AND dss.has_items
  ) INTO v_has_sales;

  RETURN QUERY
  WITH it AS (
    SELECT i.id, i.name::TEXT AS name, ic.name::TEXT AS cat_name, ic.sort_order,
           i.uom::TEXT AS uom, i.full_box_grams,
           COALESCE(i.allowance_percent, 5)::NUMERIC AS allow_pct,
           COALESCE(i.tasting_allowance_grams, 15)::NUMERIC AS allow_floor
    FROM public.items i
    JOIN public.item_categories ic ON ic.id = i.category_id
    WHERE ic.brand_id = v_brand AND i.is_active AND i.count_frequency = 'daily'
  ),
  op AS (
    SELECT DISTINCT ON (c.item_id) c.item_id, c.quantity, c.count_date
    FROM public.pancake_stock_counts c
    WHERE c.store_id = p_store_id
      AND c.count_date >= p_from AND c.count_date <= p_to
      AND c.session = 'opening'
    ORDER BY c.item_id, c.count_date ASC
  ),
  cl AS (
    SELECT DISTINCT ON (c.item_id) c.item_id, c.quantity, c.count_date
    FROM public.pancake_stock_counts c
    WHERE c.store_id = p_store_id
      AND c.count_date >= p_from AND c.count_date <= p_to
      AND c.session = 'closing'
    ORDER BY c.item_id, c.count_date DESC
  ),
  rec AS (
    SELECT po.item_id, SUM(CASE WHEN po.movement = 'transfer_out' THEN -po.quantity ELSE po.quantity END) AS q
    FROM public.purchase_orders po
    WHERE po.store_id = p_store_id AND po.entry_date >= p_from AND po.entry_date <= p_to
    GROUP BY po.item_id
  ),
  pin AS (
    SELECT pr.output_item_id AS item_id, SUM(pl.quantity * pr.output_grams_per_unit) AS q
    FROM public.daily_prep_logs pl
    JOIN public.pancake_prep_recipes pr ON pr.code = pl.recipe_code AND pr.brand_id = v_brand
    WHERE pl.store_id = p_store_id AND pl.entry_date >= p_from AND pl.entry_date <= p_to
      AND pr.output_item_id IS NOT NULL
    GROUP BY pr.output_item_id
  ),
  pout AS (
    SELECT (ing->>'item_id')::uuid AS item_id,
           SUM(pl.quantity * COALESCE((ing->>'grams_per_unit')::numeric, 0)) AS q
    FROM public.daily_prep_logs pl
    JOIN public.pancake_prep_recipes pr ON pr.code = pl.recipe_code AND pr.brand_id = v_brand
    CROSS JOIN LATERAL jsonb_array_elements(pr.ingredients) AS ing
    WHERE pl.store_id = p_store_id AND pl.entry_date >= p_from AND pl.entry_date <= p_to
    GROUP BY (ing->>'item_id')::uuid
  ),
  wst AS (
    SELECT dw.item_id, SUM(dw.quantity_wasted) AS q
    FROM public.daily_wastage_log dw
    WHERE dw.store_id = p_store_id AND dw.entry_date >= p_from AND dw.entry_date <= p_to
    GROUP BY dw.item_id
  ),
  sld AS (
    SELECT it.id AS item_id,
           SUM(sl.quantity * COALESCE((ing->>'grams')::numeric, 0)) AS q
    FROM public.pancake_sales_lines(p_store_id, p_from, p_to) sl
    CROSS JOIN LATERAL jsonb_array_elements(sl.ingredients) AS ing
    JOIN it ON (
      (NULLIF(ing->>'item_id', '') IS NOT NULL AND (ing->>'item_id')::uuid = it.id)
      OR lower(trim(COALESCE(ing->>'item_name', ''))) = lower(trim(it.name))
    )
    WHERE sl.recipe_id IS NOT NULL
    GROUP BY it.id
  ),
  calc AS (
    SELECT
      it.*,
      op.quantity AS oq, op.count_date AS od,
      cl.quantity AS cq, cl.count_date AS cd,
      COALESCE(rec.q, 0) AS rq,
      COALESCE(pin.q, 0) AS piq,
      COALESCE(pout.q, 0) AS poq,
      COALESCE(wst.q, 0) AS wq,
      COALESCE(sld.q, 0) AS sq,
      -- Scale floor gently for multi-day periods (same principle as BR)
      GREATEST(
        ROUND(it.allow_floor * LEAST(3.0, 1 + (v_days - 1) * 0.15)),
        ROUND((COALESCE(sld.q, 0) + COALESCE(pout.q, 0)) * (it.allow_pct / 100.0))
      ) AS alw
    FROM it
    LEFT JOIN op ON op.item_id = it.id
    LEFT JOIN cl ON cl.item_id = it.id
    LEFT JOIN rec ON rec.item_id = it.id
    LEFT JOIN pin ON pin.item_id = it.id
    LEFT JOIN pout ON pout.item_id = it.id
    LEFT JOIN wst ON wst.item_id = it.id
    LEFT JOIN sld ON sld.item_id = it.id
  )
  SELECT
    c.id,
    c.name,
    c.cat_name,
    c.uom,
    c.full_box_grams,
    c.oq,
    c.od,
    ROUND(c.rq, 1),
    ROUND(c.piq, 1),
    ROUND(c.poq, 1),
    c.cq,
    c.cd,
    CASE WHEN c.oq IS NOT NULL AND c.cq IS NOT NULL THEN ROUND(c.oq + c.rq + c.piq - c.cq, 1) ELSE NULL END AS used,
    ROUND(c.sq, 1) AS sold,
    ROUND(c.wq, 1) AS wasted,
    CASE WHEN c.oq IS NOT NULL THEN ROUND(c.oq + c.rq + c.piq - c.poq - c.sq - c.wq, 1) ELSE NULL END AS expected_closing,
    -- Positive gap = shortage (more gone than expected); Negative gap = gain/excess (matches BRReport!)
    CASE WHEN c.oq IS NOT NULL AND c.cq IS NOT NULL
      THEN ROUND((c.oq + c.rq + c.piq - c.poq - c.sq - c.wq) - c.cq, 1)
      ELSE NULL END AS gap,
    c.alw AS allowance,
    c.allow_pct,
    (CASE
      WHEN c.oq IS NULL OR c.cq IS NULL THEN 'NOT_COUNTED'
      WHEN NOT v_has_sales AND c.poq = 0 THEN 'NO_SALES'
      WHEN ((c.oq + c.rq + c.piq - c.poq - c.sq - c.wq) - c.cq) > c.alw THEN 'OVER'
      WHEN ((c.oq + c.rq + c.piq - c.poq - c.sq - c.wq) - c.cq) < -GREATEST(c.alw, 50) THEN 'CHECK'
      ELSE 'OK'
    END)::TEXT AS status
  FROM calc c
  ORDER BY c.sort_order, c.name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
