-- =====================================================================
-- 040_99_pancakes_categories_and_packs.sql
-- Organizes 99 Pancakes daily tracked items into proper categories
-- (Spreads & Chocolates, Syrups & Compotes, Toppings & Garnishes,
-- Base & Dairy, Prepared Batters) and configures pack sizes (e.g. Milk Tetra = 1000 ml).
-- Safe to re-run (idempotent).
-- =====================================================================

-- 1. Create proper 99 Pancakes categories
INSERT INTO public.item_categories (id, brand_id, name, sort_order) VALUES
  ('ca000000-0000-0000-0000-000000000101', '11111111-1111-1111-1111-111111111111', 'Spreads & Chocolates', 10),
  ('ca000000-0000-0000-0000-000000000102', '11111111-1111-1111-1111-111111111111', 'Syrups & Compotes',    20),
  ('ca000000-0000-0000-0000-000000000103', '11111111-1111-1111-1111-111111111111', 'Toppings & Garnishes', 30),
  ('ca000000-0000-0000-0000-000000000104', '11111111-1111-1111-1111-111111111111', 'Base & Dairy',         40),
  ('ca000000-0000-0000-0000-000000000105', '11111111-1111-1111-1111-111111111111', 'Prepared Batters',     50)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order;

-- 2. Assign each of the 18 tracked items to its proper category, unit, and pack size
DO $$
DECLARE
  v_brand UUID := '11111111-1111-1111-1111-111111111111';
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      -- Spreads & Chocolates
      ('Nutella Chocolate', 'ca000000-0000-0000-0000-000000000101'::uuid, 'Spreads & Chocolates', 'grams', 'kg', NULL::numeric),
      ('Dark Chocolate',    'ca000000-0000-0000-0000-000000000101'::uuid, 'Spreads & Chocolates', 'grams', 'kg', NULL::numeric),
      ('Milk Chocolate',    'ca000000-0000-0000-0000-000000000101'::uuid, 'Spreads & Chocolates', 'grams', 'kg', NULL::numeric),
      ('Biscoff Spread',    'ca000000-0000-0000-0000-000000000101'::uuid, 'Spreads & Chocolates', 'grams', 'kg', NULL::numeric),
      ('Pistachio Spread',  'ca000000-0000-0000-0000-000000000101'::uuid, 'Spreads & Chocolates', 'grams', 'kg', NULL::numeric),
      ('Almond Chocolate',  'ca000000-0000-0000-0000-000000000101'::uuid, 'Spreads & Chocolates', 'grams', 'kg', NULL::numeric),
      -- Syrups & Compotes
      ('Maple Syrup',       'ca000000-0000-0000-0000-000000000102'::uuid, 'Syrups & Compotes',    'grams', 'kg', NULL::numeric),
      ('Caramel Sauce',     'ca000000-0000-0000-0000-000000000102'::uuid, 'Syrups & Compotes',    'grams', 'kg', NULL::numeric),
      ('Blueberry Compote', 'ca000000-0000-0000-0000-000000000102'::uuid, 'Syrups & Compotes',    'grams', 'kg', NULL::numeric),
      -- Toppings & Garnishes
      ('KitKat Bites',      'ca000000-0000-0000-0000-000000000103'::uuid, 'Toppings & Garnishes', 'grams', 'kg', NULL::numeric),
      ('Choco Chips',       'ca000000-0000-0000-0000-000000000103'::uuid, 'Toppings & Garnishes', 'grams', 'kg', NULL::numeric),
      ('Almond Flakes',     'ca000000-0000-0000-0000-000000000103'::uuid, 'Toppings & Garnishes', 'grams', 'kg', NULL::numeric),
      -- Base & Dairy (Milk Tetra = 1000 ml per tetra pack -> Unopened Packs + Open Pack ml)
      ('Miracle Premix',    'ca000000-0000-0000-0000-000000000104'::uuid, 'Base & Dairy',         'grams', 'kg', NULL::numeric),
      ('Milk Tetra',        'ca000000-0000-0000-0000-000000000104'::uuid, 'Base & Dairy',         'ml',    'lt', 1000::numeric),
      ('Butter',            'ca000000-0000-0000-0000-000000000104'::uuid, 'Base & Dairy',         'grams', 'kg', NULL::numeric),
      ('Oil',               'ca000000-0000-0000-0000-000000000104'::uuid, 'Base & Dairy',         'grams', 'kg', NULL::numeric),
      -- Prepared Batters
      ('Waffle Batter',     'ca000000-0000-0000-0000-000000000105'::uuid, 'Prepared Batters',     'grams', 'kg', NULL::numeric),
      ('Pancake Batter',    'ca000000-0000-0000-0000-000000000105'::uuid, 'Prepared Batters',     'grams', 'kg', NULL::numeric)
    ) AS t(name, cat_id, grp, uom, rista_unit, pack_size)
  LOOP
    UPDATE public.items i
    SET category_id = rec.cat_id,
        stock_group = rec.grp,
        uom = rec.uom::item_uom,
        rista_unit = rec.rista_unit,
        full_box_grams = rec.pack_size,
        tare_grams = 0
    FROM public.item_categories ic
    WHERE i.category_id = ic.id
      AND ic.brand_id = v_brand
      AND lower(i.name) = lower(rec.name);
  END LOOP;
END $$;
