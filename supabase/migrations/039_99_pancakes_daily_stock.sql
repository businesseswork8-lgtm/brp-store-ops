-- =====================================================================
-- 039_99_pancakes_daily_stock.sql
-- 99 Pancakes daily tracked stock (18 net-weight items),
-- Nutella Cake & Batter Prep recipes/logs, and updated stock_variance_report.
-- Safe to re-run (idempotent).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Ensure 99 Pancakes Daily Tracked category exists
-- ---------------------------------------------------------------------
INSERT INTO public.item_categories (id, brand_id, name, sort_order)
VALUES ('ca000000-0000-0000-0000-000000000099', '11111111-1111-1111-1111-111111111111', 'Daily Tracked Stock', 10)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. Seed / activate the 18 daily-tracked 99 Pancakes items (net weight, grams)
--    First set other 99 Pancakes items to count_frequency = 'none' so only
--    these 18 start in daily tracking (admins can add/remove anytime).
-- ---------------------------------------------------------------------
UPDATE public.items i
SET count_frequency = 'none', is_daily_tracked = false
FROM public.item_categories ic
WHERE i.category_id = ic.id
  AND ic.brand_id = '11111111-1111-1111-1111-111111111111'
  AND i.count_frequency = 'daily';

DO $$
DECLARE
  v_brand UUID := '11111111-1111-1111-1111-111111111111';
  v_cat   UUID := 'ca000000-0000-0000-0000-000000000099';
  rec     RECORD;
  v_id    UUID;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('Nutella Chocolate',   '123',       587.29::numeric, 'Raw Material'),
      ('Dark Chocolate',      '353',       406.88::numeric, 'Raw Material'),
      ('Milk Chocolate',      '1288',      340.73::numeric, 'Raw Material'),
      ('Biscoff Spread',      '1524',     1260.00::numeric, 'Raw Material'),
      ('Pistachio Spread',    '99PAN3634',1084.29::numeric, 'Raw Material'),
      ('Almond Chocolate',    '3038',      446.27::numeric, 'Raw Material'),
      ('Miracle Premix',      '257',       294.52::numeric, 'Raw Material'),
      ('Milk Tetra',          '126',        75.53::numeric, 'Raw Material'),
      ('Butter',              '127',       220.57::numeric, 'Raw Material'),
      ('Oil',                 '253',       155.00::numeric, 'Raw Material'),
      ('Blueberry Compote',   '116',       481.67::numeric, 'Raw Material'),
      ('Maple Syrup',         NULL,          NULL::numeric, 'Raw Material'),
      ('KitKat Bites',        '712',       803.92::numeric, 'Raw Material'),
      ('Choco Chips',         '118',       314.55::numeric, 'Raw Material'),
      ('Almond Flakes',       '136',      1343.23::numeric, 'Raw Material'),
      ('Caramel Sauce',       '3602',      696.00::numeric, 'Raw Material'),
      ('Waffle Batter',       NULL,          NULL::numeric, 'Prepared Batter'),
      ('Pancake Batter',      NULL,          NULL::numeric, 'Prepared Batter')
    ) AS t(name, rista_sku, rate, stock_group)
  LOOP
    SELECT i.id INTO v_id
    FROM public.items i
    JOIN public.item_categories ic ON ic.id = i.category_id
    WHERE ic.brand_id = v_brand
      AND (
        lower(i.name) = lower(rec.name)
        OR (rec.rista_sku IS NOT NULL AND i.rista_sku = rec.rista_sku)
      )
    LIMIT 1;

    IF v_id IS NOT NULL THEN
      UPDATE public.items
      SET name = rec.name,
          rista_sku = COALESCE(rec.rista_sku, rista_sku),
          rista_unit = 'kg',
          uom = 'grams',
          tare_grams = 0,
          rate = COALESCE(rec.rate, rate),
          stock_group = rec.stock_group,
          count_frequency = 'daily',
          is_daily_tracked = true,
          is_active = true
      WHERE id = v_id;
    ELSE
      INSERT INTO public.items (
        category_id, name, uom, purchase_unit_name, purchase_unit_qty,
        rista_sku, rista_unit, rate, stock_group, tare_grams,
        count_frequency, is_daily_tracked, is_active
      ) VALUES (
        v_cat, rec.name, 'grams', 'kg', 1000,
        rec.rista_sku, 'kg', rec.rate, rec.stock_group, 0,
        'daily', true, true
      );
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 3. Configurable Prep Recipes (Nutella Cake, Waffle Batter, Pancake Batter)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pancake_prep_recipes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id UUID NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  unit_label TEXT NOT NULL DEFAULT 'batch',
  output_item_id UUID REFERENCES public.items(id) ON DELETE SET NULL,
  output_grams_per_unit NUMERIC NOT NULL DEFAULT 0 CHECK (output_grams_per_unit >= 0),
  ingredients JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.pancake_prep_recipes ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_pancake_prep_recipes_updated_at ON public.pancake_prep_recipes;
CREATE TRIGGER update_pancake_prep_recipes_updated_at BEFORE UPDATE ON public.pancake_prep_recipes
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS "View pancake prep recipes" ON public.pancake_prep_recipes;
CREATE POLICY "View pancake prep recipes" ON public.pancake_prep_recipes FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Editors manage pancake prep recipes" ON public.pancake_prep_recipes;
CREATE POLICY "Editors manage pancake prep recipes" ON public.pancake_prep_recipes FOR ALL
  USING (public.is_editor()) WITH CHECK (public.is_editor());

-- Seed default recipes (owner can customize exact grams in Items & Recipes settings)
DO $$
DECLARE
  v_brand    UUID := '11111111-1111-1111-1111-111111111111';
  v_nutella  UUID;
  v_premix   UUID;
  v_oil      UUID;
  v_butter   UUID;
  v_waffle   UUID;
  v_pancake  UUID;
BEGIN
  SELECT i.id INTO v_nutella FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'nutella chocolate' LIMIT 1;
  SELECT i.id INTO v_premix  FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'miracle premix' LIMIT 1;
  SELECT i.id INTO v_oil     FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'oil' LIMIT 1;
  SELECT i.id INTO v_butter  FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'butter' LIMIT 1;
  SELECT i.id INTO v_waffle  FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'waffle batter' LIMIT 1;
  SELECT i.id INTO v_pancake FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id WHERE ic.brand_id = v_brand AND lower(i.name) = 'pancake batter' LIMIT 1;

  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'nutella_pastry', 'Nutella Pastry', 'pastry', NULL, 0,
    CASE WHEN v_nutella IS NOT NULL
      THEN jsonb_build_array(jsonb_build_object('item_id', v_nutella, 'item_name', 'Nutella Chocolate', 'grams_per_unit', 30))
      ELSE '[]'::jsonb
    END
  )
  ON CONFLICT (code) DO NOTHING;

  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'nutella_cake', 'Nutella Cake (500g)', 'cake', NULL, 0,
    CASE WHEN v_nutella IS NOT NULL
      THEN jsonb_build_array(jsonb_build_object('item_id', v_nutella, 'item_name', 'Nutella Chocolate', 'grams_per_unit', 100))
      ELSE '[]'::jsonb
    END
  )
  ON CONFLICT (code) DO NOTHING;

  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'waffle_batter', 'Waffle Batter', 'batch', v_waffle, 2000,
    (
      SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('item_id', v_premix, 'item_name', 'Miracle Premix', 'grams_per_unit', 1000) AS x WHERE v_premix IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_oil,    'item_name', 'Oil',            'grams_per_unit', 100)  AS x WHERE v_oil IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_butter, 'item_name', 'Butter',         'grams_per_unit', 50)   AS x WHERE v_butter IS NOT NULL
      ) s
    )
  )
  ON CONFLICT (code) DO NOTHING;

  INSERT INTO public.pancake_prep_recipes (brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients)
  VALUES (
    v_brand, 'pancake_batter', 'Pancake Batter (incl. Crepes)', 'batch', v_pancake, 2200,
    (
      SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('item_id', v_premix, 'item_name', 'Miracle Premix', 'grams_per_unit', 1000) AS x WHERE v_premix IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_oil,    'item_name', 'Oil',            'grams_per_unit', 80)   AS x WHERE v_oil IS NOT NULL
        UNION ALL
        SELECT jsonb_build_object('item_id', v_butter, 'item_name', 'Butter',         'grams_per_unit', 40)   AS x WHERE v_butter IS NOT NULL
      ) s
    )
  )
  ON CONFLICT (code) DO NOTHING;
END $$;

-- ---------------------------------------------------------------------
-- 4. Daily Prep Logs (Nutella cakes made, Waffle/Pancake batter batches made)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_prep_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  recipe_code TEXT NOT NULL REFERENCES public.pancake_prep_recipes(code) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  quantity NUMERIC NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  staff_member_id UUID REFERENCES public.staff_members(id) ON DELETE SET NULL,
  submitted_by_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, recipe_code, entry_date)
);

CREATE INDEX IF NOT EXISTS daily_prep_logs_lookup ON public.daily_prep_logs(store_id, entry_date DESC);
ALTER TABLE public.daily_prep_logs ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_daily_prep_logs_updated_at ON public.daily_prep_logs;
CREATE TRIGGER update_daily_prep_logs_updated_at BEFORE UPDATE ON public.daily_prep_logs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS "View daily prep logs" ON public.daily_prep_logs;
CREATE POLICY "View daily prep logs" ON public.daily_prep_logs FOR SELECT
  USING (public.is_super_admin() OR public.is_admin() OR public.has_store_access(store_id));

DROP POLICY IF EXISTS "Store writes daily prep logs" ON public.daily_prep_logs;
CREATE POLICY "Store writes daily prep logs" ON public.daily_prep_logs FOR ALL
  USING (public.store_can_write(store_id, entry_date))
  WITH CHECK (public.store_can_write(store_id, entry_date));

DROP POLICY IF EXISTS "Editors manage daily prep logs" ON public.daily_prep_logs;
CREATE POLICY "Editors manage daily prep logs" ON public.daily_prep_logs FOR ALL
  USING (public.is_editor()) WITH CHECK (public.is_editor());

-- ---------------------------------------------------------------------
-- 5. Update stock_variance_report to account for prep_in and prep_out
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.stock_variance_report(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.stock_variance_report(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  item_id UUID, item_name TEXT, stock_group TEXT, uom TEXT, rista_unit TEXT, count_frequency TEXT,
  rista_sku TEXT, rate NUMERIC,
  opening_date DATE, opening NUMERIC, received NUMERIC, prep_in NUMERIC, prep_out NUMERIC,
  wastage NUMERIC, used NUMERIC,
  system_closing NUMERIC, closing_date DATE, actual_closing NUMERIC,
  variance NUMERIC, variance_percent NUMERIC, variance_amount NUMERIC,
  days INTEGER, days_with_sales_data INTEGER, status TEXT
) AS $$
DECLARE v_brand UUID;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;
  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;

  RETURN QUERY
  WITH it AS (
    SELECT i.id, i.name::TEXT AS name, COALESCE(i.stock_group, ic.name)::TEXT AS grp, i.uom::TEXT AS uom,
           i.rista_unit, i.count_frequency, i.rista_sku, i.rate
    FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id
    WHERE ic.brand_id = v_brand AND i.is_active
  ),
  closing AS (
    SELECT DISTINCT ON (sc.item_id) sc.item_id, sc.count_date, sc.quantity
    FROM public.stock_counts sc WHERE sc.store_id = p_store_id AND sc.count_date <= p_to
    ORDER BY sc.item_id, sc.count_date DESC
  ),
  opening AS (
    SELECT DISTINCT ON (sc.item_id) sc.item_id, sc.count_date, sc.quantity
    FROM public.stock_counts sc JOIN closing c ON c.item_id = sc.item_id
    WHERE sc.store_id = p_store_id
      AND sc.count_date < c.count_date
      AND (p_from IS NULL OR sc.count_date <= p_from)
    ORDER BY sc.item_id, sc.count_date DESC
  ),
  win AS (
    SELECT it.*, o.count_date AS od, o.quantity AS oq, c.count_date AS cd, c.quantity AS cq
    FROM it JOIN closing c ON c.item_id = it.id JOIN opening o ON o.item_id = it.id
  ),
  rec AS (
    SELECT w.id, SUM(CASE WHEN po.movement = 'transfer_out' THEN -po.quantity ELSE po.quantity END) AS q
    FROM win w
    JOIN public.purchase_orders po ON po.item_id = w.id AND po.store_id = p_store_id
     AND po.entry_date > w.od AND po.entry_date <= w.cd
    GROUP BY w.id
  ),
  pin AS (
    SELECT w.id, SUM(pl.quantity * pr.output_grams_per_unit) AS q
    FROM win w
    JOIN public.pancake_prep_recipes pr ON pr.output_item_id = w.id AND pr.brand_id = v_brand
    JOIN public.daily_prep_logs pl ON pl.recipe_code = pr.code AND pl.store_id = p_store_id
     AND pl.entry_date > w.od AND pl.entry_date <= w.cd
    GROUP BY w.id
  ),
  pout AS (
    SELECT w.id, SUM(pl.quantity * COALESCE((ing->>'grams_per_unit')::numeric, 0)) AS q
    FROM win w
    JOIN public.pancake_prep_recipes pr ON pr.brand_id = v_brand
    CROSS JOIN LATERAL jsonb_array_elements(pr.ingredients) AS ing
    JOIN public.daily_prep_logs pl ON pl.recipe_code = pr.code AND pl.store_id = p_store_id
     AND pl.entry_date > w.od AND pl.entry_date <= w.cd
    WHERE (ing->>'item_id')::uuid = w.id
    GROUP BY w.id
  ),
  wst AS (
    SELECT w.id, SUM(dw.quantity_wasted) AS q
    FROM win w
    JOIN public.daily_wastage_log dw ON dw.item_id = w.id AND dw.store_id = p_store_id
     AND dw.entry_date > w.od AND dw.entry_date <= w.cd
    GROUP BY w.id
  ),
  ups AS (
    SELECT w.id AS wid, u.id AS uid, u.date_from, u.date_to
    FROM win w
    JOIN public.rista_consumption_uploads u ON u.store_id = p_store_id
     AND u.date_from > w.od AND u.date_to <= w.cd
  ),
  covered AS (
    SELECT wid, SUM(date_to - date_from + 1)::INTEGER AS d FROM ups GROUP BY wid
  ),
  usedq AS (
    SELECT w.id,
           SUM(l.ideal_qty * public.unit_factor(l.unit, w.uom)) AS q,
           bool_or(public.unit_factor(l.unit, w.uom) IS NULL) AS bad_unit,
           MAX(l.rate) FILTER (WHERE l.rate IS NOT NULL) AS r
    FROM win w JOIN ups ON ups.wid = w.id
    JOIN public.rista_consumption_lines l ON l.upload_id = ups.uid AND l.sku = w.rista_sku
    GROUP BY w.id
  ),
  calc AS (
    SELECT w.*,
           COALESCE(rec.q, 0) AS rq,
           COALESCE(pin.q, 0) AS piq,
           COALESCE(pout.q, 0) AS poq,
           COALESCE(wst.q, 0) AS wq,
           COALESCE(u.q, 0) AS uq,
           COALESCE(u.bad_unit, false) AS bad_unit,
           COALESCE(w.rate, u.r) AS rt,
           COALESCE(public.unit_factor(COALESCE(w.rista_unit, 'nos'), w.uom), 1) AS f,
           (w.cd - w.od)::INTEGER AS d, COALESCE(cv.d, 0) AS dc
    FROM win w
    LEFT JOIN rec ON rec.id = w.id
    LEFT JOIN pin ON pin.id = w.id
    LEFT JOIN pout ON pout.id = w.id
    LEFT JOIN wst ON wst.id = w.id
    LEFT JOIN usedq u ON u.id = w.id
    LEFT JOIN covered cv ON cv.wid = w.id
  )
  SELECT c.id, c.name, c.grp, c.uom, c.rista_unit, c.count_frequency, c.rista_sku, c.rt,
         c.od, c.oq, c.rq, ROUND(c.piq, 3), ROUND(c.poq, 3), c.wq, ROUND(c.uq, 3),
         ROUND(c.oq + c.rq + c.piq - c.poq - c.wq - c.uq, 3) AS system_closing,
         c.cd, c.cq,
         ROUND(c.cq - (c.oq + c.rq + c.piq - c.poq - c.wq - c.uq), 3) AS variance,
         CASE WHEN (c.uq + c.poq) > 0 THEN ROUND((c.cq - (c.oq + c.rq + c.piq - c.poq - c.wq - c.uq)) / (c.uq + c.poq) * 100, 1) END,
         ROUND((c.cq - (c.oq + c.rq + c.piq - c.poq - c.wq - c.uq)) / c.f * COALESCE(c.rt, 0), 2) AS variance_amount,
         c.d, c.dc,
         (CASE
            WHEN c.rista_sku IS NULL AND c.piq = 0 AND c.poq = 0 THEN 'NO_SKU'
            WHEN c.bad_unit THEN 'UNIT_MISMATCH'
            WHEN c.dc < c.d AND c.rista_sku IS NOT NULL THEN 'SALES_DATA_MISSING'
            WHEN c.oq + c.rq + c.piq - c.poq - c.wq - c.uq < 0 THEN 'CHECK_RECEIVED'
            WHEN c.cq - (c.oq + c.rq + c.piq - c.poq - c.wq - c.uq) < 0 THEN 'SHORT'
            WHEN c.cq - (c.oq + c.rq + c.piq - c.poq - c.wq - c.uq) > 0 THEN 'EXCESS'
            ELSE 'OK'
          END)::TEXT
  FROM calc c
  ORDER BY ABS(ROUND((c.cq - (c.oq + c.rq + c.piq - c.poq - c.wq - c.uq)) / c.f * COALESCE(c.rt, 0), 2)) DESC, c.name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
