-- =====================================================================
-- 048_br_store_nonbulk_stock.sql
-- Store-wise non-bulk stock (Prepack, Cakes, Sticks & Bars, Bakery & Waffles,
-- Syrups & Spreads) mapped to TJUK landing cost (incl. GST) for full
-- Live Freezer Inventory stock valuation & category breakdown.
-- Note: Ice Cream Bulks and 900gm/637gm Roll Cakes remain live from
-- br_flavour_counts + br_bulk_tubs so nothing is double-counted.
-- Safe to run multiple times (idempotent).
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.br_nonbulk_stock (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  category_group TEXT NOT NULL,
  sub_category TEXT NOT NULL,
  item_name TEXT NOT NULL,
  flavour TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'pcs',
  pack_size NUMERIC NOT NULL DEFAULT 1 CHECK (pack_size > 0),
  quantity NUMERIC NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  baseline_date DATE NOT NULL DEFAULT '2026-12-06',
  tjuk_price NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (tjuk_price >= 0),
  include_in_value BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, sub_category, item_name, flavour)
);

CREATE INDEX IF NOT EXISTS idx_br_nonbulk_stock_store
  ON public.br_nonbulk_stock (store_id, sort_order, category_group);

ALTER TABLE public.br_nonbulk_stock ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "View br_nonbulk_stock for accessed stores" ON public.br_nonbulk_stock;
DROP POLICY IF EXISTS "Editors manage br_nonbulk_stock" ON public.br_nonbulk_stock;

CREATE POLICY "View br_nonbulk_stock for accessed stores" ON public.br_nonbulk_stock
  FOR SELECT USING (public.can_view_store(store_id));

CREATE POLICY "Editors manage br_nonbulk_stock" ON public.br_nonbulk_stock
  FOR ALL
  USING (public.can_edit_store(store_id))
  WITH CHECK (public.can_edit_store(store_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.br_nonbulk_stock TO authenticated;

ALTER TABLE public.br_nonbulk_stock
  ADD COLUMN IF NOT EXISTS baseline_date DATE NOT NULL DEFAULT '2026-12-06';

-- Non-bulk stock inward / transfer / wastage ledger (linked to Store Deliveries)
CREATE TABLE IF NOT EXISTS public.br_nonbulk_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  nonbulk_item_id UUID NOT NULL REFERENCES public.br_nonbulk_stock(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  movement TEXT NOT NULL DEFAULT 'received' CHECK (movement IN ('received', 'transfer_in', 'transfer_out', 'wastage')),
  quantity NUMERIC NOT NULL CHECK (quantity > 0),
  po_reference TEXT,
  staff_member_id UUID REFERENCES public.staff_members(id) ON DELETE SET NULL,
  submitted_by_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_br_nonbulk_movements_store_date
  ON public.br_nonbulk_movements (store_id, entry_date DESC);

ALTER TABLE public.br_nonbulk_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "View br_nonbulk_movements for accessed stores" ON public.br_nonbulk_movements;
DROP POLICY IF EXISTS "Editors manage br_nonbulk_movements" ON public.br_nonbulk_movements;
DROP POLICY IF EXISTS "Store inserts br_nonbulk_movements" ON public.br_nonbulk_movements;
DROP POLICY IF EXISTS "Store deletes today br_nonbulk_movements" ON public.br_nonbulk_movements;

CREATE POLICY "View br_nonbulk_movements for accessed stores" ON public.br_nonbulk_movements
  FOR SELECT USING (public.can_view_store(store_id));

CREATE POLICY "Editors manage br_nonbulk_movements" ON public.br_nonbulk_movements
  FOR ALL
  USING (public.can_edit_store(store_id))
  WITH CHECK (public.can_edit_store(store_id));

CREATE POLICY "Store inserts br_nonbulk_movements" ON public.br_nonbulk_movements
  FOR INSERT
  WITH CHECK (public.store_can_write(store_id, entry_date));

CREATE POLICY "Store deletes today br_nonbulk_movements" ON public.br_nonbulk_movements
  FOR DELETE
  USING (public.store_can_write(store_id, entry_date) AND entry_date = public.business_date());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.br_nonbulk_movements TO authenticated;

-- Seed Baskin Robbins Borivali West with audited stock + TJUK landing costs (incl. 5% GST)
DO $$
DECLARE
  v_store_id UUID;
BEGIN
  SELECT id INTO v_store_id
  FROM public.stores
  WHERE brand_id = '22222222-2222-2222-2222-222222222222'
    AND name ILIKE '%borivali%'
  LIMIT 1;

  IF v_store_id IS NULL THEN
    RAISE NOTICE 'No Borivali Baskin Robbins store found; skipping seed.';
    RETURN;
  END IF;

  INSERT INTO public.br_nonbulk_stock (
    store_id, category_group, sub_category, item_name, flavour,
    unit, pack_size, quantity, tjuk_price, include_in_value, notes, sort_order
  ) VALUES
    -- PREPACK: 700ml Tubs (TJUK invoice prices incl. 5% GST)
    (v_store_id, 'Prepack', '700ml Tub', 'Classic Vanilla 700ml', 'Classic Vanilla', 'pcs', 1, 0, 245.99, true, 'TJUK ₹234.28 + 5% GST', 10),
    (v_store_id, 'Prepack', '700ml Tub', 'Fresh Fruit V.B. Strawberry 700ml', 'Very Berry Strawberry', 'pcs', 1, 3, 245.99, true, 'TJUK ₹234.28 + 5% GST', 11),
    (v_store_id, 'Prepack', '700ml Tub', 'Butterscotch Ribbon 700ml', 'Butterscotch Ribbon', 'pcs', 1, 2, 245.99, true, 'TJUK ₹234.28 + 5% GST', 12),
    (v_store_id, 'Prepack', '700ml Tub', 'Bavarian Chocolate 700ml', 'Bavarian Chocolate', 'pcs', 1, 4, 356.51, true, 'TJUK ₹339.53 + 5% GST', 13),
    (v_store_id, 'Prepack', '700ml Tub', 'Mississippi Mud 700ml', 'Mississippi Mud', 'pcs', 1, 2, 356.51, true, 'TJUK ₹339.53 + 5% GST', 14),
    (v_store_id, 'Prepack', '700ml Tub', 'Honey Nut Crunch 700ml', 'Honey Nut Crunch', 'pcs', 1, 3, 371.99, true, 'TJUK ₹354.28 + 5% GST', 15),
    (v_store_id, 'Prepack', '700ml Tub', 'Cotton Candy 700ml', 'Cotton Candy', 'pcs', 1, 5, 356.51, true, 'TJUK ₹339.53 + 5% GST', 16),
    (v_store_id, 'Prepack', '700ml Tub', 'Fresh Fruit Alphonso Mango 700ml', 'Alphonso Mango', 'pcs', 1, 4, 291.41, true, 'TJUK ₹277.53 + 5% GST', 17),
    (v_store_id, 'Prepack', '700ml Tub', 'Dutch Chocolate 700ml', 'Dutch Chocolate', 'pcs', 1, 1, 291.41, true, 'TJUK ₹277.53 + 5% GST', 18),

    -- PREPACK: 450ml Tubs (TJUK invoice prices incl. 5% GST)
    (v_store_id, 'Prepack', '450ml Tub', 'Vanilla 450ml', 'Vanilla', 'pcs', 1, 2, 168.00, true, 'TJUK ₹160.00 + 5% GST', 20),
    (v_store_id, 'Prepack', '450ml Tub', 'Belgian Bliss 450ml', 'Belgian Bliss', 'pcs', 1, 2, 222.30, true, 'TJUK ₹211.71 + 5% GST', 21),
    (v_store_id, 'Prepack', '450ml Tub', 'Cookies N Cream 450ml', 'Cookies N Cream', 'pcs', 1, 2, 222.30, true, 'TJUK ₹211.71 + 5% GST', 22),
    (v_store_id, 'Prepack', '450ml Tub', 'Cotton Candy 450ml', 'Cotton Candy', 'pcs', 1, 1, 222.30, true, 'TJUK ₹211.71 + 5% GST', 23),
    (v_store_id, 'Prepack', '450ml Tub', 'Fresh Fruit Alphonso Mango 450ml', 'Alphonso Mango', 'pcs', 1, 3, 196.00, true, 'TJUK ₹186.67 + 5% GST', 24),
    (v_store_id, 'Prepack', '450ml Tub', 'Gold Medal Ribbon 450ml', 'Gold Medal Ribbon', 'pcs', 1, 3, 222.30, true, 'TJUK ₹211.71 + 5% GST', 25),
    (v_store_id, 'Prepack', '450ml Tub', 'Hopscotch Butterscotch 450ml', 'Hopscotch Butterscotch', 'pcs', 1, 3, 222.30, true, 'TJUK ₹211.71 + 5% GST', 26),
    (v_store_id, 'Prepack', '450ml Tub', 'Honey Nut Crunch 450ml', 'Honey Nut Crunch', 'pcs', 1, 3, 230.84, true, 'TJUK ₹219.85 + 5% GST', 27),
    (v_store_id, 'Prepack', '450ml Tub', 'Mississippi Mud 450ml', 'Mississippi Mud', 'pcs', 1, 1, 230.84, true, 'TJUK ₹219.85 + 5% GST', 28),
    (v_store_id, 'Prepack', '450ml Tub', 'Three Cheers Chocolate 450ml', 'Three Cheers Chocolate', 'pcs', 1, 6, 165.20, true, 'TJUK ₹157.33 + 5% GST', 29),
    (v_store_id, 'Prepack', '450ml Tub', 'Black Currant 450ml', 'Black Currant', 'pcs', 1, 2, 222.30, true, 'Divine 450ml tier (editable)', 30),
    (v_store_id, 'Prepack', '450ml Tub', 'Hazelnut Gelato 450ml', 'Hazelnut Gelato', 'pcs', 1, 1, 230.84, true, 'Gourmet/Gelato 450ml tier (editable)', 31),

    -- PREPACK: Rocks 192ml, 175ml Sundae Cups, 100ml NAS Cups
    (v_store_id, 'Prepack', 'Rocks 192ml', 'Rocks Tub 192ml', 'Mississippi Mud', 'pcs', 1, 3, 186.00, true, 'TJUK ₹177.14 + 5% GST', 35),
    (v_store_id, 'Prepack', 'Rocks 192ml', 'Rocks Tub 192ml', 'Hazelnut Rocher', 'pcs', 1, 7, 186.00, true, 'TJUK ₹177.14 + 5% GST', 36),
    (v_store_id, 'Prepack', 'Prepack 175ml Sundae', 'Sundae Cup 175ml', 'Fruit Overload', 'pcs', 1, 6, 97.50, true, 'TJUK ₹585 / 6 pcs', 37),
    (v_store_id, 'Prepack', 'Prepack 175ml Sundae', 'Sundae Cup 175ml', 'Mississippi Mud', 'pcs', 1, 1, 97.50, true, 'TJUK ₹585 / 6 pcs', 38),
    (v_store_id, 'Prepack', 'No Added Sugar 100ml', 'NAS Cup 100ml', 'Alphonso Mango', 'pcs', 1, 7, 55.00, true, 'TJUK ₹660 / 12 pcs', 39),
    (v_store_id, 'Prepack', 'No Added Sugar 100ml', 'NAS Cup 100ml', 'Mississippi Mud', 'pcs', 1, 10, 60.50, true, 'TJUK ₹726 / 12 pcs', 40),

    -- CAKES: 500gm & 350gm Cakes (900gm/637gm Roll Cakes are live from br_flavour_counts)
    (v_store_id, 'Cakes', '500gm Cake', 'Black Forest Cake 500gm', 'Black Forest', 'pcs', 1, 0, 419.40, true, 'TJUK ₹399.43 + 5% GST', 50),
    (v_store_id, 'Cakes', '500gm Cake', 'Chocolate Truffle Cake 500gm', 'Chocolate Truffle', 'pcs', 1, 0, 432.00, true, 'TJUK ₹411.43 + 5% GST', 51),
    (v_store_id, 'Cakes', '500gm Cake', 'Alphonso Mango Cake 500gm', 'Alphonso Mango', 'pcs', 1, 2, 419.40, true, 'TJUK ₹399.43 + 5% GST', 52),
    (v_store_id, 'Cakes', '500gm Cake', 'Pineapple Cake 500gm', 'Pineapple', 'pcs', 1, 1, 432.00, true, 'TJUK ₹411.43 + 5% GST', 53),
    (v_store_id, 'Cakes', '500gm Cake', 'Pistachio Caramel Cake 500gm', 'Pistachio Caramel', 'pcs', 1, 0, 465.00, true, 'TJUK ₹442.85 + 5% GST', 54),
    (v_store_id, 'Cakes', '500gm Cake', 'Red Velvet Fantasy Cake 500gm', 'Red Velvet Fantasy', 'pcs', 1, 0, 465.00, true, 'TJUK ₹442.85 + 5% GST', 55),
    (v_store_id, 'Cakes', '500gm Cake', 'Biscoff Cake (Lotus) 500gm', 'Lotus Biscoff', 'pcs', 1, 4, 525.00, true, 'TJUK ₹500.00 + 5% GST', 56),
    (v_store_id, 'Cakes', '500gm Cake', 'Dutch Choco Kitkat Cake 500gm', 'Dutch Choco Kitkat', 'pcs', 1, 3, 525.00, true, 'TJUK ₹500.00 + 5% GST', 57),
    (v_store_id, 'Cakes', '500gm Cake', 'Blueberry Cake 500gm', 'Blueberry', 'pcs', 1, 1, 465.00, true, 'Divine 500gm cake tier (editable)', 58),
    (v_store_id, 'Cakes', '500gm Cake', 'Cotton Candy Cake 500gm', 'Cotton Candy', 'pcs', 1, 1, 465.00, true, 'Divine 500gm cake tier (editable)', 59),
    (v_store_id, 'Cakes', '350gm Cake', 'Dubai Chocolate I/C Cake 350gm', 'Dubai Chocolate', 'pcs', 1, 0, 340.38, true, 'TJUK ₹324.17 + 5% GST', 60),

    -- STICKS & BARS
    (v_store_id, 'Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Vanilla Choco', 'pcs', 1, 0, 49.00, true, 'Per stick', 70),
    (v_store_id, 'Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Choco Vanilla / Double Choco Bar', 'pcs', 1, 5, 61.75, true, 'TJUK ₹741 / 12 pcs', 71),
    (v_store_id, 'Sticks & Bars', 'Sticks & Bars', 'Stick / Bar', 'Almond Caramel', 'pcs', 1, 0, 55.00, true, 'Per stick', 72),

    -- BAKERY & WAFFLES
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Lava Cake', '', 'pcs', 1, 14, 53.13, true, 'TJUK ₹637.56 / 12 pcs', 80),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Walnut Brownie', '', 'pcs', 1, 53, 58.00, true, 'Per piece', 81),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Chocolate Brownie', '', 'pcs', 1, 40, 53.00, true, 'Per piece', 82),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Cheesecake', '', 'pcs', 1, 20, 110.00, true, 'Per piece', 83),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Tiramisu Cheesecake', '', 'pcs', 1, 7, 124.00, true, 'Per piece', 84),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Blueberry Muffin', '', 'pcs', 1, 7, 87.00, true, 'Per piece', 85),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Choco Muffin', '', 'pcs', 1, 6, 98.00, true, 'Per piece', 86),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Frozen Brownie Waffle', '', 'pcs', 1, 0, 30.20, true, 'TJUK ₹604.07 / 20 pcs', 87),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Frozen Choco Chip Waffle', '', 'pcs', 1, 0, 28.88, true, 'TJUK ₹577.50 / 20 pcs', 88),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Frozen Cheesecake Waffle', '', 'pcs', 1, 6, 39.39, true, 'TJUK ₹787.71 / 20 pcs', 89),
    (v_store_id, 'Bakery & Waffles', 'Bakery & Waffles', 'Plain Waffle (Original)', '', 'pcs', 1, 8, 28.88, true, 'Waffle tier (editable)', 90),

    -- SYRUPS, SPREADS & SHAKES
    (v_store_id, 'Syrups & Spreads', 'Syrups & Shakes', 'Chocolate Syrup 1kg', '', 'pack', 1, 2, 184.80, true, 'TJUK ₹176 + 5% GST per 1kg bottle', 100),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Shakes', 'Hot Fudge', '', 'pack', 1, 1, 254.00, true, 'Per pack', 101),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'Ferrero Nutella 350gm', '', 'g', 350, 583, 421.58, true, 'TJUK ₹421.58 per 350g jar', 102),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'Milk Choco Spread 1kg', '', 'g', 1000, 500, 577.50, true, 'TJUK ₹577.50 per 1kg tub', 103),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'Blueberry Topping 500gm', '', 'g', 500, 280, 317.63, true, 'TJUK ₹317.63 per 500g bottle', 104),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'Coloured Sprinkles 200gm', '', 'g', 200, 300, 79.23, true, 'TJUK ₹79.23 per 200g pack', 105),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'Vanilla Marshmallow 100gm', '', 'g', 100, 120, 187.11, true, 'TJUK ₹187.11 per 100g pack', 106),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Shakes', '200ml Milkshake Bottle', '', 'pcs', 1, 0, 48.75, true, 'TJUK ₹292.51 / 6 pcs', 107),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Shakes', 'Vanilla Milkshake 1L Tetra Pack', '', 'pack', 1, 2, 140.91, true, 'TJUK ₹134.20 + 5% GST per 1L pack', 108),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'White Chocolate Spread', '', 'g', 1000, 150, 577.50, true, 'Spread tier per 1kg (editable)', 109),
    (v_store_id, 'Syrups & Spreads', 'Syrups & Waffles Raw', 'Biscoff Spread', '', 'g', 1000, 100, 750.00, true, 'Spread tier per 1kg (editable)', 110)
  ON CONFLICT (store_id, sub_category, item_name, flavour) DO NOTHING;

  -- Also seed the same catalog (with qty = 0) for any other active Baskin Robbins stores (e.g. Kandivali West)
  INSERT INTO public.br_nonbulk_stock (
    store_id, category_group, sub_category, item_name, flavour,
    unit, pack_size, quantity, baseline_date, tjuk_price, include_in_value, notes, sort_order
  )
  SELECT
    s.id, b.category_group, b.sub_category, b.item_name, b.flavour,
    b.unit, b.pack_size, 0, b.baseline_date, b.tjuk_price, b.include_in_value, b.notes, b.sort_order
  FROM public.stores s
  JOIN public.br_nonbulk_stock b ON b.store_id = v_store_id
  WHERE s.brand_id = '22222222-2222-2222-2222-222222222222'
    AND s.id <> v_store_id
  ON CONFLICT (store_id, sub_category, item_name, flavour) DO NOTHING;
END $$;
