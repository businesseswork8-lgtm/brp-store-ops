-- =====================================================================
-- 042_99_pancakes_closing_only.sql
-- Switches 99 Pancakes to CLOSING-ONLY stock tracking:
--   - Opening stock for any day/period = previous day's Closing stock
--     (latest closing count strictly before p_from; falls back to an
--     opening count on p_from if one was recorded earlier).
--   - Sales, Stock Inward, Prep, and Wastage are summed strictly between
--     opening_date and closing_date (entry_date > opening_date AND <= closing_date).
-- Safe to re-run (idempotent). Zero impact on Baskin Robbins.
-- =====================================================================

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
  -- Closing count: latest closing weigh inside [p_from, p_to]
  cl AS (
    SELECT DISTINCT ON (c.item_id) c.item_id, c.quantity, c.count_date
    FROM public.pancake_stock_counts c
    WHERE c.store_id = p_store_id
      AND c.count_date >= p_from AND c.count_date <= p_to
      AND c.session = 'closing'
    ORDER BY c.item_id, c.count_date DESC
  ),
  -- Opening count: previous closing weigh strictly before p_from
  -- (fallback: if an 'opening' session exists on p_from, use it when no prior closing exists)
  op AS (
    SELECT DISTINCT ON (c.item_id) c.item_id, c.quantity, c.count_date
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
