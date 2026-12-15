-- =====================================================================
-- 050_99_pancakes_recipes_and_report_fixes.sql
-- Comprehensive 99 Pancakes recipe & stock-report fixes:
--   1. Set Miracle Premix full_box_grams = 1000 (1 kg packs -> Pack + Open UI)
--   2. Add Dark Batter prep recipe (no Red Batter — discontinued)
--   3. Fix wrong Waffle, Pancake & Milkshake recipes from 99/Recipie images
--   4. Add missing Waffle Cakes (Single & Double Layer), Gourmet Pancakes (8 Pc),
--      Pocket Waffle Boxes, 300ml Shakes (incl. Kit Kat & Bubblelisious Oreo),
--      and Caramelized Banana Waffle
--   5. Fix pancake_sales_lines: include Option rows (combos), handle 8 Pc /
--      Waffle Cakes / Pocket Waffles / King Kong vs 300ml Shakes, and fix aliases
--   6. Fix pancake_period_report: sum movements strictly per-item between
--      (opening_date, closing_date], fix item_days allowance & NO_SALES check
-- Safe to re-run (idempotent).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Miracle Premix = 1000 g per pack (so staff enter Unopened Packs + Open g)
-- ---------------------------------------------------------------------
UPDATE public.items i
SET full_box_grams = 1000
FROM public.item_categories ic
WHERE i.category_id = ic.id
  AND ic.brand_id = '11111111-1111-1111-1111-111111111111'
  AND lower(i.name) = 'miracle premix';

-- ---------------------------------------------------------------------
-- 2. Add Dark Batter prep recipe (SOP: 1000g Premix + 250g Oil + 1150g Water + 100g Cocoa = 2500g)
--    Red Batter is intentionally omitted (discontinued).
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_brand  UUID := '11111111-1111-1111-1111-111111111111';
  v_premix UUID;
  v_oil    UUID;
BEGIN
  SELECT i.id INTO v_premix FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'miracle premix' LIMIT 1;
  SELECT i.id INTO v_oil    FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'oil' LIMIT 1;

  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'dark_batter', 'Dark Batter (Waffle Cakes / Gourmet)', 'batch', NULL, 2500,
    (
      SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('item_id', v_premix, 'item_name', 'Miracle Premix', 'grams_per_unit', 1000) AS x WHERE v_premix IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_oil,    'item_name', 'Oil',            'grams_per_unit', 250)  AS x WHERE v_oil IS NOT NULL
      ) s
    )
  )
  ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    unit_label = EXCLUDED.unit_label,
    output_grams_per_unit = EXCLUDED.output_grams_per_unit,
    ingredients = EXCLUDED.ingredients;
END $$;

-- ---------------------------------------------------------------------
-- 3. Deactivate erroneous/duplicate menu recipes replaced below
-- ---------------------------------------------------------------------
UPDATE public.pancake_menu_recipes
SET is_active = false
WHERE brand_id = '11111111-1111-1111-1111-111111111111'
  AND (
    (product_type = 'Waffle' AND product_name = 'Biscoff Waffle')
    OR (product_type = 'Milkshake' AND serving_size = '1 Pc' AND product_name IN (
      'King Kong Nutella Shake', 'Chocoholic Shake', 'Magical Strawberry Shake', 'Mango Shake'
    ))
  );

-- Rename legacy misnamed waffles if they exist under old names so no stale active duplicates remain
UPDATE public.pancake_menu_recipes
SET product_name = 'Creamy Strawberry Waffle',
    match_words  = 'creamy strawberry waffle,cheesy strawberry waffle'
WHERE brand_id = '11111111-1111-1111-1111-111111111111'
  AND product_type = 'Waffle'
  AND product_name = 'Cheesy Strawberry Waffle'
  AND NOT EXISTS (
    SELECT 1 FROM public.pancake_menu_recipes x
    WHERE x.brand_id = '11111111-1111-1111-1111-111111111111'
      AND x.product_type = 'Waffle'
      AND x.product_name = 'Creamy Strawberry Waffle'
      AND x.serving_size = '1 Pc'
  );

UPDATE public.pancake_menu_recipes
SET product_name = 'Maple Magic Waffle',
    match_words  = 'maple magic waffle,magic magic waffle'
WHERE brand_id = '11111111-1111-1111-1111-111111111111'
  AND product_type = 'Waffle'
  AND product_name = 'Magic Magic Waffle'
  AND NOT EXISTS (
    SELECT 1 FROM public.pancake_menu_recipes x
    WHERE x.brand_id = '11111111-1111-1111-1111-111111111111'
      AND x.product_type = 'Waffle'
      AND x.product_name = 'Maple Magic Waffle'
      AND x.serving_size = '1 Pc'
  );

-- ---------------------------------------------------------------------
-- 4. Upsert all verified & new recipes from 99/Recipie images
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_brand UUID := '11111111-1111-1111-1111-111111111111';
  rec RECORD;
  v_ings JSONB;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      -- Fixes to existing Pancakes (from Pancakes recipe.jpeg & 21.40.10*.jpeg)
      ('Pancake', 'Chocolate Bonaffee', '12 Pc', 'chocolate bonaffee,choco banoffee,banoffee',
        '[{"n":"Pancake Batter","g":110},{"n":"Milk Chocolate","g":25},{"n":"Caramel Sauce","g":20},{"n":"Vanilla Cream Mix","g":30},{"n":"Banana","g":75},{"n":"Chip Sprinklers Dark","g":1.5},{"n":"Chip Sprinklers White","g":1.5},{"n":"Icing Sugar","g":1}]'),
      ('Pancake', 'Chocolate Lovely', '6 Pc', 'chocolate lovely,choco lovely',
        '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Brownie Slab","g":10},{"n":"Dark Chocolate","g":15},{"n":"Nutella Chocolate","g":5},{"n":"White Chocolate Filling","g":5},{"n":"Caramel Balls","g":5},{"n":"Choco Chips","g":2.5},{"n":"Rice Crispies","g":2}]'),
      ('Pancake', 'Crunchy Bubblegum', '6 Pc', 'crunchy bubblegum',
        '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Crunchy Bubblegum","g":20},{"n":"Oreo","g":1.5}]'),
      ('Pancake', 'Red Velvet', '6 Pc', 'red velvet',
        '[{"n":"Red Velvet Batter","g":55},{"n":"Icing Sugar","g":1},{"n":"Cream Cheese","g":15},{"n":"Cheese Cake Crumble","g":10},{"n":"Red Velvet Cookies","g":10},{"n":"White Chocolate Filling","g":15}]'),
      ('Pancake', 'Almond Licious Pancake', '12 Pc', 'almond licious pancake,almighty almond',
        '[{"n":"Pancake Batter","g":110},{"n":"Icing Sugar","g":1},{"n":"Almond Chocolate","g":30},{"n":"Almond Flakes","g":5}]'),
      ('Pancake', 'Almond Licious Pancake', '6 Pc', 'almond licious pancake,almighty almond',
        '[{"n":"Pancake Batter","g":55},{"n":"Icing Sugar","g":0.5},{"n":"Almond Chocolate","g":15},{"n":"Almond Flakes","g":2.5}]'),
      ('Pancake', 'Strawberry Nutella Pancakes', '12 Pc', 'strawberry nutella,strawberry pancakes',
        '[{"n":"Pancake Batter","g":110},{"n":"Nutella Chocolate","g":50},{"n":"Fresh Strawberry","g":50},{"n":"Icing Sugar","g":1}]'),
      ('Pancake', 'Strawberry Nutella Pancakes', '6 Pc', 'strawberry nutella,strawberry pancakes',
        '[{"n":"Pancake Batter","g":55},{"n":"Nutella Chocolate","g":25},{"n":"Fresh Strawberry","g":25},{"n":"Icing Sugar","g":0.5}]'),

      -- Fixes & additions to Full Waffles (from WhatsApp Image 2026-12-09 at 20.28.55.jpeg + LTO Excel)
      ('Waffle', 'Chocolate Heaven Waffle', '1 Pc', 'chocolate heaven,choco heaven',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Dark Chocolate","g":35}]'),
      ('Waffle', 'Naughty Nutella Waffle', '1 Pc', 'naughty nutella waffle,naughty nutella',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Nutella Chocolate","g":35}]'),
      ('Waffle', 'XOXO Waffle', '1 Pc', 'xoxo,xoxo choco',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Dark Chocolate","g":15},{"n":"Nutella Chocolate","g":15},{"n":"White Chocolate Filling","g":15},{"n":"Rice Crispies","g":5}]'),
      ('Waffle', 'Kit Kat Waffle', '1 Pc', 'kit kat waffle,kitkat waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Dark Chocolate","g":25},{"n":"KitKat Bites","g":15}]'),
      ('Waffle', 'Almond Affair Waffle', '1 Pc', 'almond affair waffle,almond licious waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Almond Chocolate","g":30},{"n":"Almond Flakes","g":2}]'),
      ('Waffle', 'Milky Way Waffle', '1 Pc', 'milky way waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Milk Chocolate","g":35}]'),
      ('Waffle', 'Bubblegum Oreo Waffle', '1 Pc', 'bubblegum oreo,bubble gum oreo',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Crunchy Bubblegum","g":30},{"n":"Oreo Crushed","g":10}]'),
      ('Waffle', 'Rainbow Waffle', '1 Pc', 'rainbow waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Whip Cream","g":10},{"n":"Dark Chocolate","g":25},{"n":"Gems","g":10},{"n":"Fruit Pebbles","g":10},{"n":"Rainbow Sprinklers","g":1}]'),
      ('Waffle', 'Lotus Biscoff Waffle', '1 Pc', 'lotus biscoff waffle,biscoff waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Whip Cream","g":10},{"n":"Biscoff Spread","g":25}]'),
      ('Waffle', 'Creamy Strawberry Waffle', '1 Pc', 'creamy strawberry waffle,cheesy strawberry waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Cream Cheese","g":25},{"n":"Strawberry Compote","g":15}]'),
      ('Waffle', 'Maple Magic Waffle', '1 Pc', 'maple magic waffle,magic magic waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Icing Sugar","g":0.1},{"n":"Maple Syrup","g":25},{"n":"Butter","g":5}]'),
      ('Waffle', 'Caramelized Banana Waffle', '1 Pc', 'caramelized banana,caramelised banana',
        '[{"n":"Waffle Batter","g":75},{"n":"Milk Chocolate","g":15},{"n":"Caramel Sauce","g":15},{"n":"Vanilla Cream Mix","g":10},{"n":"Banana","g":75},{"n":"Chip Sprinklers Dark","g":1.25},{"n":"Chip Sprinklers White","g":1.25},{"n":"Icing Sugar","g":1.1}]'),
      ('Waffle', 'Strawberry Nutella Waffle', '1 Pc', 'strawberry nutella waffle,strawberry waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Nutella Chocolate","g":45},{"n":"Fresh Strawberry","g":35},{"n":"Icing Sugar","g":0.5}]'),

      -- Pocket Waffle Boxes (from WhatsApp Image 2026-12-09 at 20.28.55 (1).jpeg)
      ('Pocket Waffle', 'Choco Pocket Waffle Box', '1 Pc', 'choco pocket waffle,mini waffle chocolate box',
        '[{"n":"Waffle Batter","g":150},{"n":"Dark Chocolate","g":25},{"n":"Nutella Chocolate","g":25},{"n":"Milk Chocolate","g":17.5},{"n":"White Chocolate Filling","g":7.5},{"n":"Dark Rice Crispy","g":1},{"n":"Icing Sugar","g":5}]'),
      ('Pocket Waffle', 'Assorted Pocket Waffle Box', '1 Pc', 'assorted pocket waffle,mini waffle assorted box',
        '[{"n":"Waffle Batter","g":150},{"n":"Biscoff Spread","g":12.5},{"n":"Dark Chocolate","g":12.5},{"n":"KitKat Bites","g":7.5},{"n":"Almond Chocolate","g":15},{"n":"Almond Flakes","g":1},{"n":"Vanilla Frosting","g":5},{"n":"Crunchy Bubblegum","g":15},{"n":"Oreo Crushed","g":1},{"n":"Icing Sugar","g":5}]'),

      -- Sweet Chocolate Duo (Brownie Brittle 12 Pc + Chocolate Heaven Waffle 1 Pc)
      ('Other', 'Sweet Chocolate Duo', '1 Pc', 'sweet chocolate duo',
        '[{"n":"Pancake Batter","g":110},{"n":"Almond Flakes","g":7},{"n":"Milk Chocolate","g":30},{"n":"Brownie Brittle Chips","g":20},{"n":"Waffle Batter","g":75},{"n":"Dark Chocolate","g":35},{"n":"Icing Sugar","g":1.1}]'),

      -- Milkshakes: King Kong (21.32.54*.jpeg) vs 300ml (20.30.59*.jpeg)
      ('Milkshake', 'King Kong Nutella Shake', 'King Kong', 'crazy nutella king kong,nutella king kong',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Nutella Chocolate","g":40},{"n":"Chocolate Fudge","g":30},{"n":"Ice","g":100},{"n":"Whip Cream","g":50},{"n":"Chocolate Ice Cream","g":50},{"n":"Nutella Injection","g":1}]'),
      ('Milkshake', 'Chocoholic Shake', 'King Kong', 'chocoholic king kong',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Dark Chocolate","g":10},{"n":"Chocolate Fudge","g":60},{"n":"Ice","g":100},{"n":"Whip Cream","g":50},{"n":"Choco Chips","g":5},{"n":"Chocolate Ice Cream","g":50}]'),
      ('Milkshake', 'Magical Strawberry Shake', 'King Kong', 'magical strawberry king kong,strawberry king kong',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Strawberry Crush","g":35},{"n":"Strawberry Compote","g":25},{"n":"Ice","g":100},{"n":"Strawberry Popping Boba","g":30},{"n":"Whip Cream","g":40},{"n":"Strawberry Ice Cream","g":50}]'),
      ('Milkshake', 'Mango Shake', 'King Kong', 'mango king kong',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Mango Crush","g":60},{"n":"Ice","g":100},{"n":"Mango Popping Boba","g":30},{"n":"Whip Cream","g":40},{"n":"Mango Ice Cream","g":50}]'),

      ('Milkshake', 'Nutella Shake', '300ml', 'crazy nutella shake,nutella shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Nutella Chocolate","g":20},{"n":"Chocolate Fudge","g":20},{"n":"Ice","g":100}]'),
      ('Milkshake', 'Chocoholic Shake', '300ml', 'chocoholic shake,chocoholic',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Dark Chocolate","g":10},{"n":"Chocolate Fudge","g":30},{"n":"Ice","g":100}]'),
      ('Milkshake', 'Magical Strawberry Shake', '300ml', 'magical strawberry shake,magical strawberry,strawberry shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Strawberry Compote","g":40},{"n":"White Chocolate Filling","g":10},{"n":"Ice","g":100}]'),
      ('Milkshake', 'Mango Shake', '300ml', 'mango shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Mango Pulp","g":40},{"n":"White Chocolate Filling","g":10},{"n":"Ice","g":100}]'),
      ('Milkshake', 'Kit Kat Shake', '300ml', 'kit kat shake,kitkat shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Chocolate Fudge","g":20},{"n":"KitKat Bites","g":19},{"n":"Ice","g":100}]'),
      ('Milkshake', 'Bubblelisious Oreo Shake', '300ml', 'bubblelisious oreo,bubblegum oreo shake,oreo shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Crunchy Bubblegum","g":25},{"n":"Oreo Crushed","g":25},{"n":"Ice","g":100}]'),

      -- Gourmet Pancakes (8 pcs) (from WhatsApp Image 2026-12-09 at 21.53.42*.jpeg)
      ('Gourmet Pancake', 'Tres Leche Classic', '8 Pc', 'tres leche classic,tres leches classic',
        '[{"n":"Pancake Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Cream Cheese Icing","g":40},{"n":"Almond Flakes","g":5},{"n":"Richs Sweetmate","g":80}]'),
      ('Gourmet Pancake', 'Tres Leche Chocoholic', '8 Pc', 'tres leche chocoholic,tres leches chocoholic,cocoa tres leches',
        '[{"n":"Dark Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Chocolate Fudge","g":20},{"n":"Cream Cheese Icing","g":40},{"n":"Caramel Balls","g":3},{"n":"Richs Sweetmate","g":80},{"n":"Cocoa Powder","g":1}]'),
      ('Gourmet Pancake', 'Tiramisu Cocoa Bliss', '8 Pc', 'tiramisu cocoa bliss,tiramisu pancakes,tiramisu',
        '[{"n":"Dark Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Coffee Spread","g":30},{"n":"Cream Cheese Icing","g":40},{"n":"Cocoa Powder","g":1}]'),
      ('Gourmet Pancake', 'Blueberry Crumble Cheesecake', '8 Pc', 'blueberry crumble cheesecake,blueberry crumble',
        '[{"n":"Pancake Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"White Chocolate Filling","g":20},{"n":"Cream Cheese Icing","g":40},{"n":"Blueberry Compote","g":30},{"n":"Cheese Cake Crumble","g":10}]'),
      ('Gourmet Pancake', 'Triple Cookie Overload', '8 Pc', 'triple cookie overload,triple choco cookie pancakes,triple choco cookie',
        '[{"n":"Pancake Batter","g":75},{"n":"Icing Sugar","g":1},{"n":"Milk Chocolate","g":30},{"n":"White Chocolate Filling","g":30},{"n":"Dark Chocolate","g":30},{"n":"KitKat Bites","g":1},{"n":"Biscoff Biscuit","g":1},{"n":"Oreo","g":1}]'),

      -- Waffle Cakes: Single Layer & Double Layer (from 21.11.39*.jpeg & 21.11.40.jpeg)
      ('Waffle Cake', 'Nutella Waffle Cake', 'Single Layer', 'nutella waffle cake,love & nutella waffle cake',
        '[{"n":"Waffle Batter","g":150},{"n":"Nutella Chocolate","g":100},{"n":"White Chocolate Filling","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Nutella Waffle Cake', 'Double Layer', 'nutella waffle cake,love & nutella waffle cake',
        '[{"n":"Waffle Batter","g":300},{"n":"Milk Chocolate","g":100},{"n":"Nutella Chocolate","g":100},{"n":"White Chocolate Filling","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Biscoff Waffle Cake', 'Single Layer', 'biscoff waffle cake',
        '[{"n":"Waffle Batter","g":150},{"n":"Biscoff Spread","g":50},{"n":"White Chocolate Filling","g":60},{"n":"Whip Cream","g":25},{"n":"Biscoff Biscuit","g":1}]'),
      ('Waffle Cake', 'Biscoff Waffle Cake', 'Double Layer', 'biscoff waffle cake',
        '[{"n":"Waffle Batter","g":300},{"n":"Biscoff Spread","g":50},{"n":"White Chocolate Filling","g":160},{"n":"Whip Cream","g":25},{"n":"Biscoff Biscuit","g":1}]'),
      ('Waffle Cake', 'KitKat Waffle Cake', 'Single Layer', 'kitkat waffle cake,kit kat waffle cake',
        '[{"n":"Waffle Batter","g":150},{"n":"Milk Chocolate","g":100},{"n":"White Chocolate Filling","g":10},{"n":"Whip Cream","g":25},{"n":"KitKat Finger","g":2}]'),
      ('Waffle Cake', 'KitKat Waffle Cake', 'Double Layer', 'kitkat waffle cake,kit kat waffle cake',
        '[{"n":"Waffle Batter","g":300},{"n":"Milk Chocolate","g":200},{"n":"White Chocolate Filling","g":10},{"n":"Whip Cream","g":25},{"n":"KitKat Finger","g":2}]'),
      ('Waffle Cake', 'Banoffee Waffle Cake', 'Single Layer', 'banoffee waffle cake,bonaffee waffle cake',
        '[{"n":"Waffle Batter","g":150},{"n":"Caramel Sauce","g":80},{"n":"Banana","g":100},{"n":"Dark Chocolate","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Banoffee Waffle Cake', 'Double Layer', 'banoffee waffle cake,bonaffee waffle cake',
        '[{"n":"Waffle Batter","g":300},{"n":"Caramel Sauce","g":80},{"n":"Milk Chocolate","g":100},{"n":"Banana","g":100},{"n":"Dark Chocolate","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Rainbow Waffle Cake', 'Single Layer', 'rainbow waffle cake',
        '[{"n":"Waffle Batter","g":150},{"n":"White Chocolate Filling","g":100},{"n":"Gems","g":10},{"n":"Rainbow Sprinklers","g":5},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Rainbow Waffle Cake', 'Double Layer', 'rainbow waffle cake',
        '[{"n":"Waffle Batter","g":300},{"n":"Milk Chocolate","g":100},{"n":"White Chocolate Filling","g":100},{"n":"Gems","g":10},{"n":"Rainbow Sprinklers","g":5},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Red Velvet Waffle Cake', 'Single Layer', 'red velvet waffle cake',
        '[{"n":"Red Velvet Batter","g":170},{"n":"Cream Cheese Icing","g":100},{"n":"Dark Chocolate","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Red Velvet Waffle Cake', 'Double Layer', 'red velvet waffle cake',
        '[{"n":"Red Velvet Batter","g":320},{"n":"Cream Cheese Icing","g":100},{"n":"Milk Chocolate","g":100},{"n":"Dark Chocolate","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Triple Choco Waffle Cake', 'Single Layer', 'triple choco waffle cake,choco loco waffle cake',
        '[{"n":"Dark Batter","g":150},{"n":"Milk Chocolate","g":100},{"n":"Dark Chocolate","g":10},{"n":"White Chocolate Filling","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Triple Choco Waffle Cake', 'Double Layer', 'triple choco waffle cake,choco loco waffle cake',
        '[{"n":"Dark Batter","g":300},{"n":"Milk Chocolate","g":100},{"n":"Dark Chocolate","g":110},{"n":"White Chocolate Filling","g":10},{"n":"Whip Cream","g":25}]'),
      ('Waffle Cake', 'Oreo Waffle Cake', 'Single Layer', 'oreo waffle cake,oh-so oreo waffle cake',
        '[{"n":"Dark Batter","g":150},{"n":"White Chocolate Filling","g":100},{"n":"Dark Chocolate","g":10},{"n":"Whip Cream","g":25},{"n":"Oreo","g":2}]'),
      ('Waffle Cake', 'Oreo Waffle Cake', 'Double Layer', 'oreo waffle cake,oh-so oreo waffle cake',
        '[{"n":"Dark Batter","g":300},{"n":"Milk Chocolate","g":100},{"n":"White Chocolate Filling","g":100},{"n":"Dark Chocolate","g":10},{"n":"Whip Cream","g":25},{"n":"Oreo","g":2}]')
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

    INSERT INTO public.pancake_menu_recipes (brand_id, product_type, product_name, serving_size, match_words, ingredients, is_active)
    VALUES (v_brand, rec.ptype, rec.pname, rec.sz, rec.kw, v_ings, true)
    ON CONFLICT (brand_id, product_type, product_name, serving_size)
    DO UPDATE SET ingredients = EXCLUDED.ingredients, match_words = EXCLUDED.match_words, is_active = true;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 5. RPC: pancake_sales_lines (handles Option/Combo components, 8 Pc,
--    Waffle Cakes, Pocket Waffles, King Kong vs 300ml Shakes, and aliases)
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
            -- Serving size checks per product type
            (r.product_type = 'Pancake' AND (
              (r.serving_size = '12 Pc' AND rl.sk ~ '12\s*p')
              OR (r.serving_size = '6 Pc' AND rl.sk ~ '6\s*p')
              OR (r.serving_size NOT IN ('12 Pc', '6 Pc'))
            ))
            OR (r.product_type = 'Waffle Cake' AND (
              (r.serving_size = 'Double Layer' AND rl.sk LIKE '%double layer%')
              OR (r.serving_size = 'Single Layer' AND rl.sk NOT LIKE '%double layer%')
            ))
            OR (r.product_type = 'Milkshake' AND (
              (r.serving_size = 'King Kong' AND rl.sk LIKE '%king kong%')
              OR (r.serving_size = '300ml' AND rl.sk NOT LIKE '%king kong%')
              OR (r.serving_size NOT IN ('King Kong', '300ml'))
            ))
            OR (r.product_type NOT IN ('Pancake', 'Waffle Cake', 'Milkshake'))
          )
          AND (
            -- Product type / category guards
            (r.product_type = 'Waffle Cake' AND rl.sk LIKE '%waffle cake%')
            OR (r.product_type = 'Pocket Waffle' AND rl.sk LIKE '%pocket%' AND rl.sk NOT LIKE '%combo%')
            OR (r.product_type = 'Waffle' AND rl.sk LIKE '%waffle%' AND rl.sk NOT LIKE '%waffle cake%' AND rl.sk NOT LIKE '%pocket%' AND rl.sk NOT LIKE '%combo%')
            OR (r.product_type = 'French Crepe' AND (rl.sk LIKE '%crepe%' OR lower(rl.category) LIKE '%crepe%'))
            OR (r.product_type = 'Pancake' AND (rl.sk LIKE '%pancake%' OR lower(rl.category) LIKE '%pancake%'))
            OR (r.product_type = 'Gourmet Pancake' AND (rl.sk LIKE '%pancake%' OR lower(rl.category) LIKE '%pancake%' OR rl.sk LIKE '%tres leche%' OR rl.sk LIKE '%tiramisu%' OR rl.sk LIKE '%blueberry crumble%' OR rl.sk LIKE '%triple cookie%'))
            OR (r.product_type = 'Add-On' AND (lower(rl.item_type) = 'add on' OR lower(rl.category) LIKE '%topping%'))
            OR (r.product_type = 'Milkshake' AND (
              r.serving_size NOT IN ('King Kong', '300ml')
              OR rl.sk LIKE '%shake%'
              OR lower(rl.category) LIKE '%beverage%'
            ))
            OR (r.product_type NOT IN ('Waffle Cake', 'Pocket Waffle', 'Waffle', 'French Crepe', 'Pancake', 'Gourmet Pancake', 'Add-On', 'Milkshake'))
          )
          AND (
            rl.sk LIKE '%' || lower(r.product_name) || '%'
            OR EXISTS (
              SELECT 1 FROM unnest(string_to_array(r.match_words, ',')) kw
              WHERE trim(kw) <> '' AND rl.sk LIKE '%' || lower(trim(kw)) || '%'
            )
          )
        ORDER BY
          CASE WHEN rl.sk LIKE '%' || lower(r.product_name) || '%' THEN 0 ELSE 1 END,
          length(r.product_name) DESC
        LIMIT 1
      ) AS auto_rid,
      -- Auto-ignore prep items (deducted at prep) + combo wrappers (components are deducted via their Option rows)
      (
        rl.sk LIKE '%nutella pastry%'
        OR rl.sk LIKE '%nutella cake%'
        OR rl.sk LIKE '%nutella injection%'
        OR rl.sk LIKE '%pocket waffle combo%'
        OR rl.sk LIKE '%waffle meal combo%'
        OR rl.sk LIKE 'surprises|%'
        OR rl.sk LIKE '%assorted macaron box%'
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

-- ---------------------------------------------------------------------
-- 6. RPC: pancake_period_report
--    Fixes:
--      a) Sums received, prep_in, prep_out, wasted, and sold strictly over
--         each item's actual count window (opening_date, closing_date]
--         (or = closing_date when opening is a same-day 'opening' session).
--      b) Scales allowance floor using actual elapsed item days (cd - od).
--      c) Checks NO_SALES across the item's actual window (even if prep_out > 0).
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
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;
  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;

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
  cl AS (
    SELECT DISTINCT ON (c.item_id) c.item_id, c.quantity, c.count_date
    FROM public.pancake_stock_counts c
    WHERE c.store_id = p_store_id
      AND c.count_date >= p_from AND c.count_date <= p_to
      AND c.session = 'closing'
    ORDER BY c.item_id, c.count_date DESC
  ),
  op AS (
    SELECT DISTINCT ON (c.item_id) c.item_id, c.quantity, c.count_date, c.session::TEXT AS session
    FROM public.pancake_stock_counts c
    WHERE c.store_id = p_store_id
      AND (
        (c.session = 'closing' AND c.count_date < p_from)
        OR (c.session = 'opening' AND c.count_date = p_from)
      )
    ORDER BY c.item_id,
      CASE WHEN c.session = 'closing' AND c.count_date < p_from THEN 0 ELSE 1 END,
      c.count_date DESC
  ),
  win AS (
    SELECT
      it.*,
      op.quantity AS oq,
      op.count_date AS od,
      op.session AS os,
      cl.quantity AS cq,
      cl.count_date AS cd,
      COALESCE(cl.count_date, p_to) AS eff_end,
      CASE
        WHEN op.count_date IS NULL THEN p_from
        WHEN op.session = 'opening' AND op.count_date = COALESCE(cl.count_date, p_to) THEN op.count_date
        ELSE (op.count_date + 1)
      END AS mov_from,
      GREATEST(1, CASE
        WHEN op.count_date IS NOT NULL AND cl.count_date IS NOT NULL THEN
          CASE WHEN op.session = 'opening' AND op.count_date = cl.count_date THEN 1 ELSE (cl.count_date - op.count_date) END
        ELSE (p_to - p_from) + 1
      END) AS item_days
    FROM it
    LEFT JOIN op ON op.item_id = it.id
    LEFT JOIN cl ON cl.item_id = it.id
  ),
  bounds AS (
    SELECT
      COALESCE(MIN(w.mov_from), p_from) AS min_d,
      COALESCE(MAX(w.eff_end), p_to) AS max_d
    FROM win w
  ),
  rec AS (
    SELECT w.id AS item_id,
           SUM(CASE WHEN po.movement = 'transfer_out' THEN -po.quantity ELSE po.quantity END) AS q
    FROM win w
    JOIN public.purchase_orders po ON po.item_id = w.id AND po.store_id = p_store_id
     AND po.entry_date >= w.mov_from AND po.entry_date <= w.eff_end
    GROUP BY w.id
  ),
  pin AS (
    SELECT w.id AS item_id,
           SUM(pl.quantity * pr.output_grams_per_unit) AS q
    FROM win w
    JOIN public.pancake_prep_recipes pr ON pr.output_item_id = w.id AND pr.brand_id = v_brand
    JOIN public.daily_prep_logs pl ON pl.recipe_code = pr.code AND pl.store_id = p_store_id
     AND pl.entry_date >= w.mov_from AND pl.entry_date <= w.eff_end
    GROUP BY w.id
  ),
  pout AS (
    SELECT w.id AS item_id,
           SUM(pl.quantity * COALESCE((ing->>'grams_per_unit')::numeric, 0)) AS q
    FROM win w
    JOIN public.pancake_prep_recipes pr ON pr.brand_id = v_brand
    CROSS JOIN LATERAL jsonb_array_elements(pr.ingredients) AS ing
    JOIN public.daily_prep_logs pl ON pl.recipe_code = pr.code AND pl.store_id = p_store_id
     AND pl.entry_date >= w.mov_from AND pl.entry_date <= w.eff_end
    WHERE NULLIF(ing->>'item_id', '') IS NOT NULL AND (ing->>'item_id')::uuid = w.id
    GROUP BY w.id
  ),
  wst AS (
    SELECT w.id AS item_id,
           SUM(dw.quantity_wasted) AS q
    FROM win w
    JOIN public.daily_wastage_log dw ON dw.item_id = w.id AND dw.store_id = p_store_id
     AND dw.entry_date >= w.mov_from AND dw.entry_date <= w.eff_end
    GROUP BY w.id
  ),
  daily_sales_deductions AS (
    SELECT
      dss.entry_date,
      it2.id AS item_id,
      SUM(sl.quantity * COALESCE((ing->>'grams')::numeric, 0)) AS q
    FROM (
      SELECT DISTINCT dss.entry_date
      FROM public.daily_sales_summary dss, bounds b
      WHERE dss.store_id = p_store_id
        AND dss.entry_date >= b.min_d
        AND dss.entry_date <= b.max_d
        AND dss.has_items
    ) dss
    CROSS JOIN LATERAL public.pancake_sales_lines(p_store_id, dss.entry_date, dss.entry_date) sl
    CROSS JOIN LATERAL jsonb_array_elements(sl.ingredients) AS ing
    JOIN it it2 ON (
      (NULLIF(ing->>'item_id', '') IS NOT NULL AND (ing->>'item_id')::uuid = it2.id)
      OR lower(trim(COALESCE(ing->>'item_name', ''))) = lower(trim(it2.name))
    )
    WHERE sl.recipe_id IS NOT NULL
    GROUP BY dss.entry_date, it2.id
  ),
  sld AS (
    SELECT w.id AS item_id, SUM(ds.q) AS q
    FROM win w
    JOIN daily_sales_deductions ds ON ds.item_id = w.id
     AND ds.entry_date >= w.mov_from AND ds.entry_date <= w.eff_end
    GROUP BY w.id
  ),
  sales_cov AS (
    SELECT w.id AS item_id,
           COUNT(DISTINCT dss.entry_date)::INTEGER AS days_with_sales
    FROM win w
    LEFT JOIN public.daily_sales_summary dss ON dss.store_id = p_store_id
     AND dss.entry_date >= w.mov_from AND dss.entry_date <= w.eff_end
     AND dss.has_items
    GROUP BY w.id
  ),
  calc AS (
    SELECT
      w.*,
      COALESCE(rec.q, 0) AS rq,
      COALESCE(pin.q, 0) AS piq,
      COALESCE(pout.q, 0) AS poq,
      COALESCE(wst.q, 0) AS wq,
      COALESCE(sld.q, 0) AS sq,
      COALESCE(sc.days_with_sales, 0) AS days_with_sales,
      GREATEST(
        ROUND(w.allow_floor * LEAST(3.0, 1 + (w.item_days - 1) * 0.15)),
        ROUND((COALESCE(sld.q, 0) + COALESCE(pout.q, 0)) * (w.allow_pct / 100.0))
      ) AS alw
    FROM win w
    LEFT JOIN rec ON rec.item_id = w.id
    LEFT JOIN pin ON pin.item_id = w.id
    LEFT JOIN pout ON pout.item_id = w.id
    LEFT JOIN wst ON wst.item_id = w.id
    LEFT JOIN sld ON sld.item_id = w.id
    LEFT JOIN sales_cov sc ON sc.item_id = w.id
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
    CASE WHEN c.oq IS NOT NULL AND c.cq IS NOT NULL
      THEN ROUND((c.oq + c.rq + c.piq - c.poq - c.sq - c.wq) - c.cq, 1)
      ELSE NULL END AS gap,
    c.alw AS allowance,
    c.allow_pct,
    (CASE
      WHEN c.oq IS NULL OR c.cq IS NULL THEN 'NOT_COUNTED'
      WHEN c.days_with_sales < c.item_days THEN 'NO_SALES'
      WHEN ((c.oq + c.rq + c.piq - c.poq - c.sq - c.wq) - c.cq) > c.alw THEN 'OVER'
      WHEN ((c.oq + c.rq + c.piq - c.poq - c.sq - c.wq) - c.cq) < -GREATEST(c.alw, 50) THEN 'CHECK'
      ELSE 'OK'
    END)::TEXT AS status
  FROM calc c
  ORDER BY c.sort_order, c.name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
