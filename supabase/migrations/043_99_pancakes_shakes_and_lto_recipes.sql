-- =====================================================================
-- 043_99_pancakes_shakes_and_lto_recipes.sql
-- Seeds the 5 LTO Strawberry Menu recipes (Pancakes, Waffle, Sundaes)
-- and 4 Milkshake recipes (King Kong Nutella, Chocoholic, Magical Strawberry, Mango)
-- with complete food ingredients (both currently tracked and untracked).
-- Safe to re-run (idempotent).
-- =====================================================================

DO $$
DECLARE
  v_brand UUID := '11111111-1111-1111-1111-111111111111';
  rec RECORD;
  v_ings JSONB;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      -- LTO Strawberry Menu
      ('Pancake', 'Strawberry Nutella Pancakes', '12 Pc', 'strawberry nutella',
        '[{"n":"Pancake Batter","g":110},{"n":"Nutella Chocolate","g":50},{"n":"Fresh Strawberry","g":50},{"n":"Icing Sugar","g":1}]'),
      ('Pancake', 'Strawberry Nutella Pancakes', '6 Pc', 'strawberry nutella',
        '[{"n":"Pancake Batter","g":55},{"n":"Nutella Chocolate","g":25},{"n":"Fresh Strawberry","g":25},{"n":"Icing Sugar","g":0.5}]'),
      ('Waffle', 'Strawberry Nutella Waffle', '1 Pc', 'strawberry nutella waffle',
        '[{"n":"Waffle Batter","g":75},{"n":"Nutella Chocolate","g":45},{"n":"Fresh Strawberry","g":35},{"n":"Icing Sugar","g":0.5}]'),
      ('Sundae', 'Strawberry Sundae', '1 Pc', 'strawberry sundae',
        '[{"n":"Pancake Batter","g":55},{"n":"Dark Chocolate","g":25},{"n":"Milk Chocolate","g":40},{"n":"Fresh Strawberry","g":75}]'),
      ('Sundae', 'Strawberry Kunafa Sundae', '1 Pc', 'strawberry kunafa sundae,kunafa sundae',
        '[{"n":"Pancake Batter","g":55},{"n":"Milk Chocolate","g":25},{"n":"Dark Chocolate","g":25},{"n":"Pistachio Spread","g":25},{"n":"Kunafa Vermicelli","g":10},{"n":"Fresh Strawberry","g":75}]'),

      -- Milkshakes
      ('Milkshake', 'King Kong Nutella Shake', '1 Pc', 'nutella king kong,nutella shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Nutella Chocolate","g":40},{"n":"Chocolate Fudge","g":25},{"n":"Ice","g":100},{"n":"Chocolate Drizzle","g":5},{"n":"Whip Cream","g":50},{"n":"Chocolate Ice Cream","g":50},{"n":"Nutella Injection","g":1}]'),
      ('Milkshake', 'Chocoholic Shake', '1 Pc', 'chocoholic',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Dark Chocolate","g":10},{"n":"Chocolate Fudge","g":60},{"n":"Ice","g":100},{"n":"Whip Cream","g":50},{"n":"Choco Chips","g":5},{"n":"Chocolate Ice Cream","g":50}]'),
      ('Milkshake', 'Magical Strawberry Shake', '1 Pc', 'magical strawberry,strawberry shake',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Strawberry Crush","g":35},{"n":"Strawberry Compote","g":25},{"n":"Ice","g":100},{"n":"Strawberry Popping Boba","g":30},{"n":"Whip Cream","g":50},{"n":"Strawberry Ice Cream","g":50}]'),
      ('Milkshake', 'Mango Shake', '1 Pc', 'mango shake,mango king kong',
        '[{"n":"Milk Tetra","g":120},{"n":"Frappe Powder","g":25},{"n":"Mango Crush","g":60},{"n":"Ice","g":100},{"n":"Mango Popping Boba","g":30},{"n":"Whip Cream","g":40},{"n":"Mango Ice Cream","g":50}]'),

      -- Beverages, Waffles & Combos
      ('Milkshake', 'Cold Coffee', '1 Pc', 'cold coffee',
        '[{"n":"Milk Tetra","g":130},{"n":"Ice","g":70},{"n":"Coffee Premix","g":30}]'),
      ('Milkshake', 'Cappuccino', '1 Pc', 'cappuccino',
        '[{"n":"Milk Tetra","g":120}]'),
      ('Milkshake', 'Cafe Latte', '1 Pc', 'cafe latte,cafe lait,latte',
        '[{"n":"Milk Tetra","g":90}]'),
      ('Milkshake', 'Frothed Milk', '1 Pc', 'frothed milk',
        '[{"n":"Milk Tetra","g":180}]'),
      ('Waffle', 'Oreo & Cream Waffle', '1 Pc', 'oreo & cream,oreo and cream',
        '[{"n":"Waffle Batter","g":75},{"n":"Whip Cream","g":20},{"n":"Oreo Biscuit","g":2},{"n":"White Chocolate Filling","g":20}]'),
      ('Other', 'Sweet Chocolate Duo', '1 Pc', 'sweet chocolate duo',
        '[{"n":"Pancake Batter","g":110},{"n":"Almond Flakes","g":7},{"n":"Milk Chocolate","g":30},{"n":"Brownie Brittle Chips","g":20},{"n":"Waffle Batter","g":37.5},{"n":"Dark Chocolate","g":15},{"n":"Icing Sugar","g":2.25}]'),

      -- Extra Topping Filling & Add-Ons (26 items from Add-On chart)
      ('Add-On', 'Dark Choco Add-On',       '1 Pc', 'dark choco,dark chocolate',        '[{"n":"Dark Chocolate","g":40}]'),
      ('Add-On', 'Milk Choco Add-On',       '1 Pc', 'milk choco,milk chocolate',        '[{"n":"Milk Chocolate","g":40}]'),
      ('Add-On', 'Nutella Spread Add-On',   '1 Pc', 'nutella',                          '[{"n":"Nutella Chocolate","g":40}]'),
      ('Add-On', 'White Choco Add-On',      '1 Pc', 'white choco,white chocolate',      '[{"n":"White Chocolate Filling","g":40}]'),
      ('Add-On', 'Bubble Gum Add-On',       '1 Pc', 'bubble gum,bubblegum',             '[{"n":"Crunchy Bubblegum","g":40}]'),
      ('Add-On', 'Biscoff Add-On',          '1 Pc', 'biscoff',                          '[{"n":"Biscoff Spread","g":40}]'),
      ('Add-On', 'Maple Syrup Add-On',      '1 Pc', 'maple',                            '[{"n":"Maple Syrup","g":30}]'),
      ('Add-On', 'Caramel Sauce Add-On',    '1 Pc', 'caramel sauce',                    '[{"n":"Caramel Sauce","g":40}]'),
      ('Add-On', 'Brownie Add-On',          '1 Pc', 'brownie chunks,brownie slab',      '[{"n":"Brownie Slab","g":20}]'),
      ('Add-On', 'Caramel Balls Add-On',    '1 Pc', 'caramel balls',                    '[{"n":"Caramel balls","g":20}]'),
      ('Add-On', 'Chips Sprinklers Add-On', '1 Pc', 'chips sprinklers,chip sprinklers', '[{"n":"Chip Sprinklers","g":15}]'),
      ('Add-On', 'Choco Chips Add-On',      '1 Pc', 'chocolate chip,choco chip',        '[{"n":"Choco Chips","g":20}]'),
      ('Add-On', 'Gems Add-On',             '1 Pc', 'gems',                             '[{"n":"Gems","g":15}]'),
      ('Add-On', 'Fruit Pebbles Add-On',    '1 Pc', 'fruit pebbles',                    '[{"n":"Fruit Pebbles","g":20}]'),
      ('Add-On', 'Rainbow Sprinklers Add-On','1 Pc','rainbow sprinkler',                '[{"n":"Rainbow Sprinklers","g":7}]'),
      ('Add-On', 'Red Velvet Cookie Add-On','1 Pc', 'red velvet cookie',                '[{"n":"Red Velvet Cookies","g":20}]'),
      ('Add-On', 'Brownie Brittle Add-On',  '1 Pc', 'brownie brittle',                  '[{"n":"Brownie Brittle Chips","g":15}]'),
      ('Add-On', 'KitKat Bites Add-On',     '1 Pc', 'kitkat,kit kat',                   '[{"n":"KitKat Bites","g":20}]'),
      ('Add-On', 'Oreo Add-On',             '1 Pc', 'oreo',                             '[{"n":"Oreo Crushed","g":10}]'),
      ('Add-On', 'Cheesecake Crumble Add-On','1 Pc','cheese cake crumble,cheesecake crumble','[{"n":"Cheese cake crumble","g":15}]'),
      ('Add-On', 'Almond Flakes Add-On',    '1 Pc', 'almond',                           '[{"n":"Almond Flakes","g":10}]'),
      ('Add-On', 'Whip Cream Add-On',       '1 Pc', 'whip cream,whipped cream',         '[{"n":"Whip Cream","g":40}]'),
      ('Add-On', 'Cream Cheese Add-On',     '1 Pc', 'cheese cream,cream cheese',        '[{"n":"Cream Cheese","g":40}]'),
      ('Add-On', 'Ice Cream Add-On',        '1 Pc', 'ice cream,icecream',               '[{"n":"Ice Cream","g":70}]'),
      ('Add-On', 'Blueberry Compote Add-On','1 Pc', 'blueberry',                        '[{"n":"Blueberry Compote","g":30}]'),
      ('Add-On', 'Strawberry Compote Add-On','1 Pc','strawberry compote',               '[{"n":"Strawberry Compote","g":30}]')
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

  -- Fix Rista short-name keywords ("Choco" instead of "Chocolate", "XoXo", etc.)
  UPDATE public.pancake_menu_recipes SET match_words = 'dark chocolate,dark choco'
    WHERE brand_id = v_brand AND product_name = 'Dark Chocolate Pancakes';
  UPDATE public.pancake_menu_recipes SET match_words = 'chocolate lovely,choco lovely'
    WHERE brand_id = v_brand AND product_name = 'Chocolate Lovely';
  UPDATE public.pancake_menu_recipes SET match_words = 'chocolate heaven,choco heaven'
    WHERE brand_id = v_brand AND product_name = 'Chocolate Heaven Waffle';
  UPDATE public.pancake_menu_recipes SET match_words = 'xoxo,xoxo choco'
    WHERE brand_id = v_brand AND product_name = 'XOXO Waffle';
  UPDATE public.pancake_menu_recipes SET match_words = 'kunafa'
    WHERE brand_id = v_brand AND product_name = 'Kunafa Pancake';
END $$;
