-- =====================================================================
-- 038_audit_fixes.sql
-- Consolidated database fixes from Full-Stack QA & Architecture Audit:
--   1. Normalize items.rista_names (TEXT) & items.allowance_percent,
--      re-seed Roll Cake flavours, serving sizes, and lowercase br_sales_map keys
--   2. Unified 6:00 AM IST business_date() without overload ambiguity
--   3. Admin store_access & active-store enforcement (can_view_store / can_edit_store)
--   4. Updated RLS across all store tables:
--        - Cash tally one-way lock (store staff can INSERT today only; cannot UPDATE/DELETE)
--        - Cash transactions locked for store staff once evening tally is saved
--        - Deliveries (purchase_orders): store staff insert today/yesterday, edit/delete today only; editors any date
--   5. Secure RPCs (save_sales_items, delete_sales_data, save_rista_consumption,
--      save_full_count, save_company_audit, refresh_rista_materials, stock_variance_report)
--   6. Roll Cake br_line_size(), br_sales_lines(), new br_sales_daily_flavour(),
--      and unified BR allowance rules in br_daily_report() & br_period_report()
-- Safe to run multiple times (idempotent).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Schema fixes, Roll Cake data repair, & lowercase br_sales_map keys
-- ---------------------------------------------------------------------
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS allowance_percent NUMERIC NOT NULL DEFAULT 5;

DO $$
DECLARE
  v_type TEXT;
BEGIN
  SELECT data_type INTO v_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'items' AND column_name = 'rista_names';

  IF v_type IS NULL THEN
    ALTER TABLE public.items ADD COLUMN rista_names TEXT NOT NULL DEFAULT '';
  ELSIF v_type = 'ARRAY' THEN
    ALTER TABLE public.items ALTER COLUMN rista_names DROP DEFAULT;
    ALTER TABLE public.items
      ALTER COLUMN rista_names TYPE TEXT
      USING COALESCE(array_to_string(rista_names, ', '), '');
    UPDATE public.items SET rista_names = '' WHERE rista_names IS NULL;
    ALTER TABLE public.items ALTER COLUMN rista_names SET DEFAULT '';
    ALTER TABLE public.items ALTER COLUMN rista_names SET NOT NULL;
  ELSE
    UPDATE public.items SET rista_names = '' WHERE rista_names IS NULL;
    ALTER TABLE public.items ALTER COLUMN rista_names SET DEFAULT '';
    ALTER TABLE public.items ALTER COLUMN rista_names SET NOT NULL;
  END IF;
END $$;

-- Ensure Roll Cake category & 6 Roll Cakes exist (in case 031/034 failed on TEXT vs ARRAY)
INSERT INTO public.item_categories (id, brand_id, name, sort_order, is_flavour) VALUES
  ('cf000000-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'Roll Cake', 5, true)
ON CONFLICT (id) DO UPDATE SET is_flavour = true, sort_order = 5;

INSERT INTO public.items (
  category_id, code, name, sub_category, is_new, uom,
  purchase_unit_name, purchase_unit_qty, is_daily_tracked, is_active,
  tare_grams, full_box_grams, rate, rista_names
)
SELECT
  'cf000000-0000-0000-0000-000000000005'::uuid,
  v.code, v.name, 'Roll Cake', false, 'grams',
  'Box', 1, true, true,
  310, v.full_box_grams, v.rate, v.rista_names
FROM (VALUES
  ('RC-001', 'Bavarian Knight Roll Cake',     900, 646.54, 'Bavarian Knight Roll Cake Slice, Bavarian Knight Roll Cake 900 gm'),
  ('RC-002', 'Classic Fudge Roll Cake',       900, 646.54, 'Classic Fudge Roll Cake Slice, Classic Fudge Roll Cake 900 gm'),
  ('RC-003', 'Iranian Pista Kulfi Roll Cake', 637, 693.45, 'Iranian Pista Kulfi Roll Cake Slice, Iranian Pista Kulfi Roll Cake 637 gm, Iranian Pista Kulfi Roll Cake 900 gm'),
  ('RC-004', 'Lotus Biscoff Roll Cake',       900, 693.45, 'Lotus Biscoff Roll Cake Slice, Lotus Biscoff Roll Cake 900 gm'),
  ('RC-005', 'Mississippi Mud Roll Cake',     900, 646.54, 'Mississippi Mud Roll Cake Slice, Mississippi Mud Roll Cake  900 gm, Mississippi Mud Roll Cake 900 gm'),
  ('RC-006', 'Red Velvet Roll Cake',          900, 646.54, 'Red Velvet Roll Cake Slice, Red Velvet Roll Cake 900 gm')
) AS v(code, name, full_box_grams, rate, rista_names)
ON CONFLICT (code) WHERE code IS NOT NULL DO UPDATE SET
  name = EXCLUDED.name,
  tare_grams = 310,
  full_box_grams = EXCLUDED.full_box_grams,
  rate = COALESCE(public.items.rate, EXCLUDED.rate),
  is_active = true,
  is_daily_tracked = true,
  rista_names = EXCLUDED.rista_names;

-- Ensure Roll Cake & Scoop serving sizes exist
INSERT INTO public.br_serving_sizes (brand_id, name, grams_ice_cream, grams_gelato, match_words, sort_order, is_active) VALUES
  ('22222222-2222-2222-2222-222222222222', 'Milkshake Scoop',         95,  95,  'milkshake', 8, true),
  ('22222222-2222-2222-2222-222222222222', 'Waffle Scoop',            40,  40,  'waffle', 9, true),
  ('22222222-2222-2222-2222-222222222222', 'Sundae Scoop',            62,  62,  'sundae', 10, true),
  ('22222222-2222-2222-2222-222222222222', 'Roll Cake 900 gm',        900, 900, 'roll cake 900, 900 gm', 11, true),
  ('22222222-2222-2222-2222-222222222222', 'Roll Cake Slice',         90,  90,  'roll cake slice, slice', 12, true),
  ('22222222-2222-2222-2222-222222222222', 'Iranian Roll Cake Slice', 80,  80,  'iranian pista kulfi roll cake slice, iranian slice', 13, true),
  ('22222222-2222-2222-2222-222222222222', 'Iranian Roll Cake 637 gm',637, 637, 'iranian pista kulfi roll cake 637, 637 gm', 14, true)
ON CONFLICT (brand_id, name) DO UPDATE SET
  is_active = true;

-- Deduplicate and lowercase all br_sales_map.sales_key values so lookups match br_sales_key()
DELETE FROM public.br_sales_map m
WHERE m.sales_key <> lower(btrim(m.sales_key))
  AND EXISTS (
    SELECT 1 FROM public.br_sales_map existing
    WHERE existing.brand_id = m.brand_id
      AND existing.sales_key = lower(btrim(m.sales_key))
  );

UPDATE public.br_sales_map
SET sales_key = lower(btrim(sales_key))
WHERE sales_key <> lower(btrim(sales_key));

WITH mappings(sales_key, item_code, size_name) AS (
  VALUES
    ('bavarian knight roll cake slice',     'RC-001', 'Roll Cake Slice'),
    ('bavarian knight roll cake 900 gm',    'RC-001', 'Roll Cake 900 gm'),
    ('classic fudge roll cake slice',       'RC-002', 'Roll Cake Slice'),
    ('classic fudge roll cake 900 gm',      'RC-002', 'Roll Cake 900 gm'),
    ('iranian pista kulfi roll cake slice', 'RC-003', 'Iranian Roll Cake Slice'),
    ('iranian pista kulfi roll cake 637 gm','RC-003', 'Iranian Roll Cake 637 gm'),
    ('lotus biscoff roll cake slice',       'RC-004', 'Roll Cake Slice'),
    ('lotus biscoff roll cake 900 gm',      'RC-004', 'Roll Cake 900 gm'),
    ('mississippi mud roll cake slice',     'RC-005', 'Roll Cake Slice'),
    ('mississippi mud roll cake  900 gm',   'RC-005', 'Roll Cake 900 gm'),
    ('mississippi mud roll cake 900 gm',    'RC-005', 'Roll Cake 900 gm'),
    ('red velvet roll cake slice',          'RC-006', 'Roll Cake Slice'),
    ('red velvet roll cake 900 gm',         'RC-006', 'Roll Cake 900 gm')
)
INSERT INTO public.br_sales_map (brand_id, sales_key, item_id, size_id)
SELECT
  '22222222-2222-2222-2222-222222222222'::uuid,
  m.sales_key,
  i.id,
  z.id
FROM mappings m
JOIN public.items i ON i.code = m.item_code
JOIN public.br_serving_sizes z
  ON z.brand_id = '22222222-2222-2222-2222-222222222222' AND z.name = m.size_name
ON CONFLICT (brand_id, sales_key) DO UPDATE SET
  item_id = EXCLUDED.item_id,
  size_id = EXCLUDED.size_id;

-- ---------------------------------------------------------------------
-- 2. Unified 6:00 AM IST business_date() without overload ambiguity
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.business_date() RETURNS DATE AS $$
  SELECT ((now() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '6 hours')::date;
$$ LANGUAGE sql STABLE;

DROP FUNCTION IF EXISTS public.business_date(TIMESTAMPTZ);
CREATE OR REPLACE FUNCTION public.business_date(p_ts TIMESTAMPTZ) RETURNS DATE AS $$
  SELECT ((p_ts AT TIME ZONE 'Asia/Kolkata') - INTERVAL '6 hours')::date;
$$ LANGUAGE sql STABLE;

-- ---------------------------------------------------------------------
-- 3. Store & Permission Helpers (Admin store_access + Active Store)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_store_access(check_store_id UUID) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active
      AND check_store_id = ANY(COALESCE(p.store_access, '{}'::uuid[]))
      AND (
        p.role <> 'store'
        OR EXISTS (SELECT 1 FROM public.stores s WHERE s.id = check_store_id AND s.is_active)
      )
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.can_view_store(check_store_id UUID) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active
      AND (
        p.role = 'super_admin'
        OR (
          p.role = 'admin'
          AND (
            p.store_access IS NULL
            OR cardinality(p.store_access) = 0
            OR check_store_id = ANY(p.store_access)
          )
        )
        OR (
          p.role = 'store'
          AND check_store_id = ANY(COALESCE(p.store_access, '{}'::uuid[]))
          AND EXISTS (SELECT 1 FROM public.stores s WHERE s.id = check_store_id AND s.is_active)
        )
      )
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.can_edit_store(check_store_id UUID) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active
      AND (
        p.role = 'super_admin'
        OR (
          p.role = 'admin'
          AND p.can_edit = true
          AND (
            p.store_access IS NULL
            OR cardinality(p.store_access) = 0
            OR check_store_id = ANY(p.store_access)
          )
        )
      )
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.store_can_write(p_store UUID, p_date DATE) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.stores s ON s.id = p_store
    WHERE p.id = auth.uid()
      AND p.is_active
      AND p.role = 'store'
      AND s.is_active
      AND p_store = ANY(COALESCE(p.store_access, '{}'::uuid[]))
  ) AND p_date BETWEEN public.business_date() - 1 AND public.business_date();
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- ---------------------------------------------------------------------
-- 4. Enforced RLS Policies Across All Store-Scoped Tables
-- ---------------------------------------------------------------------

-- stores
DROP POLICY IF EXISTS "Users can view stores they have access to" ON public.stores;
CREATE POLICY "Users can view stores they have access to" ON public.stores
  FOR SELECT USING (public.can_view_store(id));

-- staff_members (Editors view & manage; store staff read-only)
DROP POLICY IF EXISTS "View staff for accessed stores" ON public.staff_members;
DROP POLICY IF EXISTS "Admins read staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Manage staff for accessed stores" ON public.staff_members;
DROP POLICY IF EXISTS "Editors manage staff_members" ON public.staff_members;
CREATE POLICY "View staff for accessed stores" ON public.staff_members
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Editors manage staff_members" ON public.staff_members
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

-- daily_stock_entries
DROP POLICY IF EXISTS "View stock entries for accessed stores" ON public.daily_stock_entries;
DROP POLICY IF EXISTS "Admins read daily_stock_entries" ON public.daily_stock_entries;
DROP POLICY IF EXISTS "Manage stock entries for accessed stores" ON public.daily_stock_entries;
DROP POLICY IF EXISTS "Editors manage daily_stock_entries" ON public.daily_stock_entries;
CREATE POLICY "View stock entries for accessed stores" ON public.daily_stock_entries
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Manage stock entries for accessed stores" ON public.daily_stock_entries
  FOR ALL USING (public.store_can_write(store_id, entry_date)) WITH CHECK (public.store_can_write(store_id, entry_date));
CREATE POLICY "Editors manage daily_stock_entries" ON public.daily_stock_entries
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

-- daily_wastage_log
DROP POLICY IF EXISTS "View wastage log for accessed stores" ON public.daily_wastage_log;
DROP POLICY IF EXISTS "Admins read daily_wastage_log" ON public.daily_wastage_log;
DROP POLICY IF EXISTS "Manage wastage log for accessed stores" ON public.daily_wastage_log;
DROP POLICY IF EXISTS "Editors manage daily_wastage_log" ON public.daily_wastage_log;
CREATE POLICY "View wastage log for accessed stores" ON public.daily_wastage_log
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Manage wastage log for accessed stores" ON public.daily_wastage_log
  FOR ALL USING (public.store_can_write(store_id, entry_date)) WITH CHECK (public.store_can_write(store_id, entry_date));
CREATE POLICY "Editors manage daily_wastage_log" ON public.daily_wastage_log
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

-- daily_tasting_log
DROP POLICY IF EXISTS "View tasting log for accessed stores" ON public.daily_tasting_log;
DROP POLICY IF EXISTS "Admins read daily_tasting_log" ON public.daily_tasting_log;
DROP POLICY IF EXISTS "Manage tasting log for accessed stores" ON public.daily_tasting_log;
DROP POLICY IF EXISTS "Editors manage daily_tasting_log" ON public.daily_tasting_log;
CREATE POLICY "View tasting log for accessed stores" ON public.daily_tasting_log
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Manage tasting log for accessed stores" ON public.daily_tasting_log
  FOR ALL USING (public.store_can_write(store_id, entry_date)) WITH CHECK (public.store_can_write(store_id, entry_date));
CREATE POLICY "Editors manage daily_tasting_log" ON public.daily_tasting_log
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

-- daily_sales_summary & daily_sales_items
DROP POLICY IF EXISTS "View sales summary for accessed stores" ON public.daily_sales_summary;
DROP POLICY IF EXISTS "Admins read daily_sales_summary" ON public.daily_sales_summary;
DROP POLICY IF EXISTS "Manage sales summary for accessed stores" ON public.daily_sales_summary;
DROP POLICY IF EXISTS "Editors manage daily_sales_summary" ON public.daily_sales_summary;
CREATE POLICY "View sales summary for accessed stores" ON public.daily_sales_summary
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Manage sales summary for accessed stores" ON public.daily_sales_summary
  FOR ALL USING (public.store_can_write(store_id, entry_date)) WITH CHECK (public.store_can_write(store_id, entry_date));
CREATE POLICY "Editors manage daily_sales_summary" ON public.daily_sales_summary
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

DROP POLICY IF EXISTS "View sales items for accessed stores" ON public.daily_sales_items;
DROP POLICY IF EXISTS "Admins read daily_sales_items" ON public.daily_sales_items;
DROP POLICY IF EXISTS "Manage sales items for accessed stores" ON public.daily_sales_items;
DROP POLICY IF EXISTS "Editors manage daily_sales_items" ON public.daily_sales_items;
CREATE POLICY "View sales items for accessed stores" ON public.daily_sales_items
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.daily_sales_summary dss WHERE dss.id = sales_summary_id AND public.can_view_store(dss.store_id))
  );
CREATE POLICY "Manage sales items for accessed stores" ON public.daily_sales_items
  FOR ALL
  USING (EXISTS (SELECT 1 FROM public.daily_sales_summary dss WHERE dss.id = sales_summary_id AND public.store_can_write(dss.store_id, dss.entry_date)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.daily_sales_summary dss WHERE dss.id = sales_summary_id AND public.store_can_write(dss.store_id, dss.entry_date)));
CREATE POLICY "Editors manage daily_sales_items" ON public.daily_sales_items
  FOR ALL
  USING (EXISTS (SELECT 1 FROM public.daily_sales_summary dss WHERE dss.id = sales_summary_id AND public.can_edit_store(dss.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.daily_sales_summary dss WHERE dss.id = sales_summary_id AND public.can_edit_store(dss.store_id)));

-- stock_counts & br_flavour_counts
DROP POLICY IF EXISTS "View stock counts" ON public.stock_counts;
DROP POLICY IF EXISTS "Store writes stock counts" ON public.stock_counts;
DROP POLICY IF EXISTS "Editors manage stock counts" ON public.stock_counts;
CREATE POLICY "View stock counts" ON public.stock_counts
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Store writes stock counts" ON public.stock_counts
  FOR ALL USING (public.store_can_write(store_id, count_date)) WITH CHECK (public.store_can_write(store_id, count_date));
CREATE POLICY "Editors manage stock counts" ON public.stock_counts
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

DROP POLICY IF EXISTS "View flavour counts" ON public.br_flavour_counts;
DROP POLICY IF EXISTS "Store writes flavour counts" ON public.br_flavour_counts;
DROP POLICY IF EXISTS "Editors manage br_flavour_counts" ON public.br_flavour_counts;
CREATE POLICY "View flavour counts" ON public.br_flavour_counts
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Store writes flavour counts" ON public.br_flavour_counts
  FOR ALL USING (public.store_can_write(store_id, count_date)) WITH CHECK (public.store_can_write(store_id, count_date));
CREATE POLICY "Editors manage br_flavour_counts" ON public.br_flavour_counts
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

-- monthly_audit_entries, company_audits, company_audit_lines
DROP POLICY IF EXISTS "View monthly audits for accessed stores" ON public.monthly_audit_entries;
DROP POLICY IF EXISTS "Admins read monthly_audit_entries" ON public.monthly_audit_entries;
DROP POLICY IF EXISTS "Manage monthly audits for accessed stores" ON public.monthly_audit_entries;
DROP POLICY IF EXISTS "Editors manage monthly_audit_entries" ON public.monthly_audit_entries;
CREATE POLICY "View monthly audits for accessed stores" ON public.monthly_audit_entries
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Editors manage monthly_audit_entries" ON public.monthly_audit_entries
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

DROP POLICY IF EXISTS "View company audits" ON public.company_audits;
DROP POLICY IF EXISTS "Editors manage company audits" ON public.company_audits;
CREATE POLICY "View company audits" ON public.company_audits
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Editors manage company audits" ON public.company_audits
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));

DROP POLICY IF EXISTS "View company audit lines" ON public.company_audit_lines;
DROP POLICY IF EXISTS "Editors manage company audit lines" ON public.company_audit_lines;
CREATE POLICY "View company audit lines" ON public.company_audit_lines
  FOR SELECT USING (EXISTS (SELECT 1 FROM public.company_audits a WHERE a.id = audit_id AND public.can_view_store(a.store_id)));
CREATE POLICY "Editors manage company audit lines" ON public.company_audit_lines
  FOR ALL
  USING (EXISTS (SELECT 1 FROM public.company_audits a WHERE a.id = audit_id AND public.can_edit_store(a.store_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.company_audits a WHERE a.id = audit_id AND public.can_edit_store(a.store_id)));

-- rista_consumption_uploads & rista_consumption_lines
DROP POLICY IF EXISTS "View consumption uploads" ON public.rista_consumption_uploads;
DROP POLICY IF EXISTS "Manage consumption uploads" ON public.rista_consumption_uploads;
CREATE POLICY "View consumption uploads" ON public.rista_consumption_uploads
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Manage consumption uploads" ON public.rista_consumption_uploads
  FOR ALL
  USING (public.can_edit_store(store_id) OR public.store_can_write(store_id, date_to))
  WITH CHECK (public.can_edit_store(store_id) OR public.store_can_write(store_id, date_to));

DROP POLICY IF EXISTS "View consumption lines" ON public.rista_consumption_lines;
DROP POLICY IF EXISTS "Manage consumption lines" ON public.rista_consumption_lines;
CREATE POLICY "View consumption lines" ON public.rista_consumption_lines
  FOR SELECT USING (EXISTS (SELECT 1 FROM public.rista_consumption_uploads u WHERE u.id = upload_id AND public.can_view_store(u.store_id)));
CREATE POLICY "Manage consumption lines" ON public.rista_consumption_lines
  FOR ALL
  USING (EXISTS (SELECT 1 FROM public.rista_consumption_uploads u WHERE u.id = upload_id AND (public.can_edit_store(u.store_id) OR public.store_can_write(u.store_id, u.date_to))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.rista_consumption_uploads u WHERE u.id = upload_id AND (public.can_edit_store(u.store_id) OR public.store_can_write(u.store_id, u.date_to))));

-- purchase_orders (Decision A4: Store can insert today/yesterday, edit/delete TODAY ONLY; Editors any date)
DROP POLICY IF EXISTS "View purchase orders for accessed stores" ON public.purchase_orders;
DROP POLICY IF EXISTS "Admins read purchase_orders" ON public.purchase_orders;
DROP POLICY IF EXISTS "Manage purchase orders for accessed stores" ON public.purchase_orders;
DROP POLICY IF EXISTS "Editors manage purchase_orders" ON public.purchase_orders;
DROP POLICY IF EXISTS "Store inserts purchase_orders" ON public.purchase_orders;
DROP POLICY IF EXISTS "Store updates today purchase_orders" ON public.purchase_orders;
DROP POLICY IF EXISTS "Store deletes today purchase_orders" ON public.purchase_orders;

CREATE POLICY "View purchase orders for accessed stores" ON public.purchase_orders
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Editors manage purchase_orders" ON public.purchase_orders
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));
CREATE POLICY "Store inserts purchase_orders" ON public.purchase_orders
  FOR INSERT WITH CHECK (public.store_can_write(store_id, entry_date));
CREATE POLICY "Store updates today purchase_orders" ON public.purchase_orders
  FOR UPDATE
  USING (public.store_can_write(store_id, entry_date) AND entry_date = public.business_date())
  WITH CHECK (public.store_can_write(store_id, entry_date) AND entry_date = public.business_date());
CREATE POLICY "Store deletes today purchase_orders" ON public.purchase_orders
  FOR DELETE
  USING (public.store_can_write(store_id, entry_date) AND entry_date = public.business_date());

-- daily_cash_tally (Decision A3: Store can INSERT today only; NEVER update/delete once saved)
DROP POLICY IF EXISTS "View cash tally for accessed stores" ON public.daily_cash_tally;
DROP POLICY IF EXISTS "Admins read daily_cash_tally" ON public.daily_cash_tally;
DROP POLICY IF EXISTS "Manage cash tally for accessed stores" ON public.daily_cash_tally;
DROP POLICY IF EXISTS "Editors manage daily_cash_tally" ON public.daily_cash_tally;
DROP POLICY IF EXISTS "Store inserts cash tally" ON public.daily_cash_tally;

CREATE POLICY "View cash tally for accessed stores" ON public.daily_cash_tally
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Editors manage daily_cash_tally" ON public.daily_cash_tally
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));
CREATE POLICY "Store inserts cash tally" ON public.daily_cash_tally
  FOR INSERT
  WITH CHECK (public.store_can_write(store_id, entry_date) AND entry_date = public.business_date());

-- daily_cash_transactions (Decision A3: Store can insert/delete today before evening tally is saved)
DROP POLICY IF EXISTS "View cash transactions for accessed stores" ON public.daily_cash_transactions;
DROP POLICY IF EXISTS "Manage cash transactions for accessed stores" ON public.daily_cash_transactions;
DROP POLICY IF EXISTS "Editors manage daily_cash_transactions" ON public.daily_cash_transactions;
DROP POLICY IF EXISTS "Store inserts cash transactions" ON public.daily_cash_transactions;
DROP POLICY IF EXISTS "Store deletes cash transactions" ON public.daily_cash_transactions;

CREATE POLICY "View cash transactions for accessed stores" ON public.daily_cash_transactions
  FOR SELECT USING (public.can_view_store(store_id));
CREATE POLICY "Editors manage daily_cash_transactions" ON public.daily_cash_transactions
  FOR ALL USING (public.can_edit_store(store_id)) WITH CHECK (public.can_edit_store(store_id));
CREATE POLICY "Store inserts cash transactions" ON public.daily_cash_transactions
  FOR INSERT
  WITH CHECK (
    public.store_can_write(store_id, entry_date)
    AND entry_date = public.business_date()
    AND NOT EXISTS (
      SELECT 1 FROM public.daily_cash_tally ct
      WHERE ct.store_id = daily_cash_transactions.store_id
        AND ct.entry_date = daily_cash_transactions.entry_date
        AND ct.tally_type = 'evening'
    )
  );
CREATE POLICY "Store deletes cash transactions" ON public.daily_cash_transactions
  FOR DELETE
  USING (
    public.store_can_write(store_id, entry_date)
    AND entry_date = public.business_date()
    AND NOT EXISTS (
      SELECT 1 FROM public.daily_cash_tally ct
      WHERE ct.store_id = daily_cash_transactions.store_id
        AND ct.entry_date = daily_cash_transactions.entry_date
        AND ct.tally_type = 'evening'
    )
  );

-- ---------------------------------------------------------------------
-- 5. Secured & Synchronized Core RPCs
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_sales_items(p_store_id UUID, p_date DATE, p_net NUMERIC, p_items JSONB)
RETURNS UUID AS $$
DECLARE v_id UUID;
BEGIN
  IF p_store_id IS NULL OR p_date IS NULL THEN
    RAISE EXCEPTION 'Store and date are required';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT (public.can_edit_store(p_store_id) OR public.store_can_write(p_store_id, p_date)) THEN
    RAISE EXCEPTION 'Not allowed to save sales for this store or date';
  END IF;

  SELECT id INTO v_id FROM public.daily_sales_summary WHERE store_id = p_store_id AND entry_date = p_date;
  IF v_id IS NULL THEN
    INSERT INTO public.daily_sales_summary (store_id, entry_date, net_sales, has_summary, submitted_by_profile_id)
    VALUES (p_store_id, p_date, p_net, false, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.daily_sales_summary
    SET net_sales = CASE WHEN NOT has_summary THEN p_net ELSE net_sales END
    WHERE id = v_id;
  END IF;

  DELETE FROM public.daily_sales_items WHERE sales_summary_id = v_id;
  INSERT INTO public.daily_sales_items (sales_summary_id, sku, item_type, item_name, variant, quantity_sold, unit_price, total_price, category)
  SELECT v_id, NULLIF(x->>'sku', ''), COALESCE(NULLIF(x->>'item_type', ''), 'Item'), x->>'item_name',
         NULLIF(x->>'variant', ''), ROUND((x->>'quantity_sold')::numeric), (x->>'unit_price')::numeric,
         (x->>'total_price')::numeric, NULLIF(x->>'category', '')
  FROM jsonb_array_elements(p_items) x;
  UPDATE public.daily_sales_summary SET has_items = true WHERE id = v_id;
  RETURN v_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.delete_sales_data(p_store_id UUID DEFAULT NULL, p_date DATE DEFAULT NULL)
RETURNS JSONB AS $$
DECLARE
  v_deleted_summaries INT := 0;
BEGIN
  IF p_store_id IS NULL OR p_date IS NULL THEN
    RAISE EXCEPTION 'Store ID and Date are required to delete sales data';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.can_edit_store(p_store_id) THEN
    RAISE EXCEPTION 'Only an Admin allowed to edit or Super Admin can delete sales data';
  END IF;

  WITH deleted_s AS (
    DELETE FROM public.daily_sales_summary
    WHERE store_id = p_store_id AND entry_date = p_date
    RETURNING id
  )
  SELECT COUNT(*) INTO v_deleted_summaries FROM deleted_s;

  RETURN jsonb_build_object(
    'success', true,
    'deleted_summaries', v_deleted_summaries
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.save_rista_consumption(
  p_store_id UUID, p_from DATE, p_to DATE, p_file TEXT, p_lines JSONB, p_replace BOOLEAN DEFAULT false)
RETURNS UUID AS $$
DECLARE v_id UUID; v_overlap TEXT;
BEGIN
  IF p_store_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'Store and date range are required';
  END IF;
  IF p_to < p_from THEN RAISE EXCEPTION 'The "to" date is before the "from" date'; END IF;
  IF auth.uid() IS NOT NULL AND NOT (public.can_edit_store(p_store_id) OR public.store_can_write(p_store_id, p_to)) THEN
    RAISE EXCEPTION 'Not allowed to save consumption data for this store or date';
  END IF;

  SELECT string_agg(to_char(date_from, 'DD Mon') || '–' || to_char(date_to, 'DD Mon'), ', ') INTO v_overlap
  FROM public.rista_consumption_uploads
  WHERE store_id = p_store_id AND date_from <= p_to AND date_to >= p_from;
  IF v_overlap IS NOT NULL THEN
    IF NOT p_replace THEN
      RAISE EXCEPTION 'OVERLAP: these dates are already uploaded (%)', v_overlap;
    END IF;
    DELETE FROM public.rista_consumption_uploads
    WHERE store_id = p_store_id AND date_from <= p_to AND date_to >= p_from;
  END IF;
  INSERT INTO public.rista_consumption_uploads (store_id, date_from, date_to, file_name, submitted_by_profile_id)
  VALUES (p_store_id, p_from, p_to, p_file, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.rista_consumption_lines (upload_id, sku, name, category, unit, ideal_qty, rate)
  SELECT v_id, x->>'sku', x->>'name', x->>'category', x->>'unit',
         COALESCE((x->>'ideal_qty')::numeric, 0), NULLIF(x->>'rate', '')::numeric
  FROM jsonb_array_elements(p_lines) x
  WHERE COALESCE(x->>'sku', '') <> '';
  RETURN v_id;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public;

CREATE OR REPLACE FUNCTION public.save_full_count(p_store_id UUID, p_date DATE, p_lines JSONB)
RETURNS JSONB AS $$
DECLARE v_brand UUID; v_saved INTEGER; v_total INTEGER;
BEGIN
  IF p_store_id IS NULL OR p_date IS NULL THEN
    RAISE EXCEPTION 'Store and date are required';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT (public.can_edit_store(p_store_id) OR public.store_can_write(p_store_id, p_date)) THEN
    RAISE EXCEPTION 'Not allowed to save full count for this store or date';
  END IF;
  SELECT brand_id INTO v_brand FROM public.stores WHERE id = p_store_id;
  SELECT count(*) INTO v_total FROM jsonb_array_elements(p_lines);
  INSERT INTO public.stock_counts (store_id, item_id, count_date, quantity, kind, submitted_by_profile_id)
  SELECT p_store_id, i.id, p_date,
         GREATEST((x->>'qty')::numeric, 0) * public.unit_factor(COALESCE(i.rista_unit, x->>'unit'), i.uom::text),
         'audit', auth.uid()
  FROM jsonb_array_elements(p_lines) x
  JOIN public.items i ON i.rista_sku = x->>'sku' AND i.is_active
  JOIN public.item_categories ic ON ic.id = i.category_id AND ic.brand_id = v_brand
  WHERE public.unit_factor(COALESCE(i.rista_unit, x->>'unit'), i.uom::text) IS NOT NULL
    AND COALESCE(i.tare_grams, 0) = 0
  ON CONFLICT (store_id, item_id, count_date) DO UPDATE SET quantity = EXCLUDED.quantity, kind = 'audit', updated_at = now();
  GET DIAGNOSTICS v_saved = ROW_COUNT;
  RETURN jsonb_build_object('saved', v_saved, 'in_file', v_total);
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public;

CREATE OR REPLACE FUNCTION public.save_company_audit(
  p_store_id UUID, p_last DATE, p_date DATE, p_file TEXT, p_totals JSONB, p_lines JSONB, p_set_counts BOOLEAN DEFAULT true)
RETURNS JSONB AS $$
DECLARE v_id UUID; v_counts JSONB := '{}'::jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_edit_store(p_store_id) THEN
    RAISE EXCEPTION 'Only an Admin allowed to edit or Super Admin can save company audits';
  END IF;
  DELETE FROM public.company_audits WHERE store_id = p_store_id AND audit_date = p_date;
  INSERT INTO public.company_audits (store_id, last_audit_date, audit_date, file_name, totals, submitted_by_profile_id)
  VALUES (p_store_id, p_last, p_date, p_file, p_totals, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.company_audit_lines (audit_id, sku, name, unit, rate, opening, received, transfer_in, transfer_out,
                                          wastage, sold, system_closing, actual_closing, variance, variance_amount)
  SELECT v_id, x->>'sku', x->>'name', x->>'unit', (x->>'rate')::numeric, (x->>'opening')::numeric, (x->>'received')::numeric,
         (x->>'trans_in')::numeric, (x->>'trans_out')::numeric, (x->>'wastage')::numeric, (x->>'sold')::numeric,
         (x->>'system')::numeric, (x->>'actual')::numeric, (x->>'variance')::numeric, (x->>'amount')::numeric
  FROM jsonb_array_elements(p_lines) x;
  IF p_set_counts THEN
    v_counts := public.save_full_count(p_store_id, p_date,
      (SELECT jsonb_agg(jsonb_build_object('sku', x->>'sku', 'qty', x->>'actual', 'unit', x->>'unit')) FROM jsonb_array_elements(p_lines) x));
  END IF;
  RETURN jsonb_build_object('audit_id', v_id) || v_counts;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public;

CREATE OR REPLACE FUNCTION public.refresh_rista_materials(p_brand UUID, p_rows JSONB) RETURNS INTEGER AS $$
DECLARE n INTEGER;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_editor() THEN
    RAISE EXCEPTION 'Only the Super Admin or an Admin allowed to edit can update the Rista list';
  END IF;
  INSERT INTO public.rista_materials (brand_id, sku, name, type, category, sub_category, unit, rate, perishable, stock_group, updated_at)
  SELECT p_brand, x->>'sku', x->>'name', NULLIF(x->>'type',''), NULLIF(x->>'category',''), NULLIF(x->>'sub_category',''),
         NULLIF(x->>'unit',''), NULLIF(x->>'rate','')::numeric, COALESCE((x->>'perishable')::boolean, false),
         NULLIF(x->>'stock_group',''), now()
  FROM jsonb_array_elements(p_rows) x WHERE COALESCE(x->>'sku','') <> '' AND COALESCE(x->>'name','') <> ''
  ON CONFLICT (brand_id, sku) DO UPDATE SET
    name = EXCLUDED.name,
    type = COALESCE(EXCLUDED.type, rista_materials.type),
    category = COALESCE(EXCLUDED.category, rista_materials.category),
    sub_category = COALESCE(EXCLUDED.sub_category, rista_materials.sub_category),
    unit = COALESCE(rista_materials.unit, EXCLUDED.unit),
    rate = COALESCE(EXCLUDED.rate, rista_materials.rate),
    stock_group = COALESCE(EXCLUDED.stock_group, rista_materials.stock_group),
    updated_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;

  UPDATE public.items i
  SET rate = COALESCE(m.rate, i.rate),
      stock_group = COALESCE(m.stock_group, i.stock_group)
  FROM public.rista_materials m, public.item_categories ic
  WHERE ic.id = i.category_id
    AND ic.brand_id = p_brand
    AND m.brand_id = p_brand
    AND m.sku = i.rista_sku
    AND (m.rate IS NOT NULL OR m.stock_group IS NOT NULL);
  RETURN n;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public;

-- Enforce can_view_store() inside stock_variance_report
DROP FUNCTION IF EXISTS public.stock_variance_report(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.stock_variance_report(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  item_id UUID, item_name TEXT, stock_group TEXT, uom TEXT, rista_unit TEXT, count_frequency TEXT,
  rista_sku TEXT, rate NUMERIC,
  opening_date DATE, opening NUMERIC, received NUMERIC, wastage NUMERIC, used NUMERIC,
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
    SELECT w.*, COALESCE(rec.q, 0) AS rq, COALESCE(wst.q, 0) AS wq, COALESCE(u.q, 0) AS uq,
           COALESCE(u.bad_unit, false) AS bad_unit,
           COALESCE(w.rate, u.r) AS rt,
           COALESCE(public.unit_factor(COALESCE(w.rista_unit, 'nos'), w.uom), 1) AS f,
           (w.cd - w.od)::INTEGER AS d, COALESCE(cv.d, 0) AS dc
    FROM win w
    LEFT JOIN rec ON rec.id = w.id LEFT JOIN wst ON wst.id = w.id
    LEFT JOIN usedq u ON u.id = w.id LEFT JOIN covered cv ON cv.wid = w.id
  )
  SELECT c.id, c.name, c.grp, c.uom, c.rista_unit, c.count_frequency, c.rista_sku, c.rt,
         c.od, c.oq, c.rq, c.wq, ROUND(c.uq, 3),
         ROUND(c.oq + c.rq - c.wq - c.uq, 3) AS system_closing,
         c.cd, c.cq,
         ROUND(c.cq - (c.oq + c.rq - c.wq - c.uq), 3) AS variance,
         CASE WHEN c.uq > 0 THEN ROUND((c.cq - (c.oq + c.rq - c.wq - c.uq)) / c.uq * 100, 1) END,
         ROUND((c.cq - (c.oq + c.rq - c.wq - c.uq)) / c.f * COALESCE(c.rt, 0), 2) AS variance_amount,
         c.d, c.dc,
         (CASE
            WHEN c.rista_sku IS NULL THEN 'NO_SKU'
            WHEN c.bad_unit THEN 'UNIT_MISMATCH'
            WHEN c.dc < c.d THEN 'SALES_DATA_MISSING'
            WHEN c.oq + c.rq - c.wq - c.uq < 0 THEN 'CHECK_RECEIVED'
            WHEN c.cq - (c.oq + c.rq - c.wq - c.uq) < 0 THEN 'SHORT'
            WHEN c.cq - (c.oq + c.rq - c.wq - c.uq) > 0 THEN 'EXCESS'
            ELSE 'OK'
          END)::TEXT
  FROM calc c
  ORDER BY ABS(ROUND((c.cq - (c.oq + c.rq - c.wq - c.uq)) / c.f * COALESCE(c.rt, 0), 2)) DESC, c.name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

-- ---------------------------------------------------------------------
-- 6. Roll Cake Size Detection & Unified BR Sales/Report RPCs
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.br_line_size(p_text TEXT) RETURNS TEXT AS $$
DECLARE t TEXT := public.br_norm2(p_text);
BEGIN
  -- 1. Roll Cakes BEFORE '@' skip / scoop / generic cake / slice skip
  IF t LIKE '% roll cake %' THEN
    IF t LIKE '% slice %' THEN
      IF t LIKE '% iranian %' THEN
        RETURN 'Iranian Roll Cake Slice';
      END IF;
      RETURN 'Roll Cake Slice';
    ELSE
      IF t LIKE '% iranian %' OR t LIKE '% 637 %' OR t LIKE '% 637gm %' OR t LIKE '% 637g %' THEN
        RETURN 'Iranian Roll Cake 637 gm';
      END IF;
      RETURN 'Roll Cake 900 gm';
    END IF;
  END IF;

  -- 2. Milkshakes, Waffles & Made-to-Order Sundaes
  IF t LIKE '% milkshake %' OR t LIKE '% shake %' THEN
    RETURN 'Milkshake Scoop';
  END IF;
  IF t LIKE '% waffle %' AND t NOT LIKE '% cone %' THEN
    RETURN 'Waffle Scoop';
  END IF;
  IF t LIKE '% sundae %' AND t NOT LIKE '% cup %' AND t NOT LIKE '% prepack %' THEN
    RETURN 'Sundae Scoop';
  END IF;

  -- 3. Not scooped from bulk tub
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
  IF t LIKE '% happiness %' THEN RETURN 'Happiness Pack'; END IF;
  IF t LIKE '% 700 ml %'  OR t LIKE '% 700ml %'  OR t LIKE '% value %' THEN RETURN 'Value Pack'; END IF;
  IF t LIKE '% 500 ml %'  OR t LIKE '% 500ml %'  OR t LIKE '% family %' THEN RETURN 'Family Pack'; END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

DROP FUNCTION IF EXISTS public.br_sales_lines(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.br_sales_lines(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  sales_key TEXT, item_name TEXT, variant TEXT, item_type TEXT, category TEXT, quantity NUMERIC,
  item_id UUID, flavour_name TEXT, size_id UUID, size_name TEXT, grams_each NUMERIC, grams NUMERIC,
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
    SELECT public.br_sales_key(si.item_name, si.variant) AS k,
           MIN(si.item_name)::TEXT AS nm,
           MIN(COALESCE(si.variant, ''))::TEXT AS vr,
           MIN(COALESCE(si.item_type, 'Item'))::TEXT AS tp,
           MIN(COALESCE(si.category, ''))::TEXT AS cat,
           SUM(si.quantity_sold)::NUMERIC AS q
    FROM public.daily_sales_items si
    JOIN public.daily_sales_summary ss ON ss.id = si.sales_summary_id
    WHERE ss.store_id = p_store_id AND ss.entry_date BETWEEN p_from AND p_to
    GROUP BY 1
  ),
  lines AS (
    SELECT rl.*,
           public.br_line_size(rl.nm || ' ' || rl.vr || ' ' || rl.cat) AS sz_name,
           public.br_norm2(rl.nm || ' ' || rl.vr) AS norm_text
    FROM raw_lines rl
  ),
  flv AS (
    SELECT DISTINCT i.id, i.name::TEXT AS name, (ic.name ILIKE '%gelato%') AS gelato,
           (ic.name ILIKE '%roll cake%' OR i.name ILIKE '%roll cake%') AS roll_cake,
           public.br_norm2(a.alias) AS nn
    FROM public.items i
    JOIN public.item_categories ic ON ic.id = i.category_id
    CROSS JOIN LATERAL unnest(string_to_array(i.name || ',' || COALESCE(i.rista_names, ''), ',')) AS a(alias)
    WHERE ic.brand_id = v_brand AND ic.is_flavour AND btrim(a.alias) <> ''
  ),
  auto AS (
    SELECT l.k,
           (SELECT f.id FROM flv f
             WHERE position(f.nn IN l.norm_text) > 0
               AND (CASE WHEN COALESCE(l.sz_name, '') LIKE '%Roll Cake%' THEN f.roll_cake ELSE NOT f.roll_cake END)
             ORDER BY length(f.nn) DESC LIMIT 1) AS fid
    FROM lines l
  ),
  pick AS (
    SELECT l.*, m.sales_key IS NOT NULL AS saved, COALESCE(m.is_ignored, false) AS ign,
           CASE WHEN m.sales_key IS NOT NULL THEN m.item_id ELSE a.fid END AS fid,
           CASE WHEN m.sales_key IS NOT NULL THEN m.size_id
                ELSE (SELECT z.id FROM public.br_serving_sizes z
                      WHERE z.brand_id = v_brand AND z.is_active AND z.name = l.sz_name LIMIT 1) END AS sid
    FROM lines l
    JOIN auto a ON a.k = l.k
    LEFT JOIN public.br_sales_map m ON m.brand_id = v_brand AND lower(btrim(m.sales_key)) = l.k
  ),
  res AS (
    SELECT p.*, f.name AS fname, f.gelato, z.name AS zname,
           CASE WHEN f.gelato THEN z.grams_gelato ELSE z.grams_ice_cream END AS each_g,
           (CASE
              WHEN p.ign THEN 'ignored'
              WHEN p.saved THEN 'saved'
              WHEN p.sz_name = 'SKIP' THEN 'skipped'
              WHEN p.fid IS NULL AND p.sz_name IS NULL THEN 'skipped'
              WHEN p.fid IS NULL AND p.sz_name = 'Waffle Scoop' THEN 'skipped'
              WHEN p.fid IS NULL THEN 'no_flavour'
              WHEN p.sid IS NULL THEN 'none'
              ELSE 'auto'
            END)::TEXT AS mb
    FROM pick p
    LEFT JOIN (SELECT DISTINCT flv.id, flv.name, flv.gelato FROM flv) f ON f.id = p.fid
    LEFT JOIN public.br_serving_sizes z ON z.id = p.sid
  )
  SELECT r.k, r.nm, r.vr, r.tp, r.cat, r.q,
         CASE WHEN r.mb IN ('auto', 'saved', 'none') THEN r.fid END,
         CASE WHEN r.mb IN ('auto', 'saved', 'none') THEN r.fname END,
         CASE WHEN r.mb IN ('auto', 'saved') THEN r.sid END,
         CASE WHEN r.mb IN ('auto', 'saved') THEN r.zname END,
         CASE WHEN r.mb IN ('auto', 'saved') THEN r.each_g END,
         CASE WHEN r.mb IN ('auto', 'saved') AND r.each_g IS NOT NULL THEN r.q * r.each_g ELSE 0 END,
         r.mb
  FROM res r
  ORDER BY (CASE r.mb WHEN 'none' THEN 0 WHEN 'no_flavour' THEN 0 WHEN 'auto' THEN 1 WHEN 'saved' THEN 1 ELSE 2 END), r.q DESC, r.nm;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
GRANT EXECUTE ON FUNCTION public.br_sales_lines(UUID, DATE, DATE) TO authenticated, anon;

-- Per-day per-flavour sales grams (for accurate per-flavour opening->closing windows in multi-day BR reports)
DROP FUNCTION IF EXISTS public.br_sales_daily_flavour(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.br_sales_daily_flavour(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  entry_date DATE,
  item_id UUID,
  grams NUMERIC
) AS $$
DECLARE v_brand UUID;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;
  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;

  RETURN QUERY
  WITH daily_lines AS (
    SELECT ss.entry_date,
           public.br_sales_key(si.item_name, si.variant) AS k,
           SUM(si.quantity_sold)::NUMERIC AS q
    FROM public.daily_sales_items si
    JOIN public.daily_sales_summary ss ON ss.id = si.sales_summary_id
    WHERE ss.store_id = p_store_id AND ss.entry_date BETWEEN p_from AND p_to
    GROUP BY 1, 2
  ),
  key_meta AS (
    SELECT public.br_sales_key(si.item_name, si.variant) AS k,
           MIN(si.item_name)::TEXT AS nm,
           MIN(COALESCE(si.variant, ''))::TEXT AS vr,
           MIN(COALESCE(si.category, ''))::TEXT AS cat
    FROM public.daily_sales_items si
    JOIN public.daily_sales_summary ss ON ss.id = si.sales_summary_id
    WHERE ss.store_id = p_store_id AND ss.entry_date BETWEEN p_from AND p_to
    GROUP BY 1
  ),
  key_norm AS (
    SELECT km.k,
           public.br_line_size(km.nm || ' ' || km.vr || ' ' || km.cat) AS sz_name,
           public.br_norm2(km.nm || ' ' || km.vr) AS norm_text
    FROM key_meta km
  ),
  flv AS (
    SELECT DISTINCT i.id, (ic.name ILIKE '%gelato%') AS gelato,
           (ic.name ILIKE '%roll cake%' OR i.name ILIKE '%roll cake%') AS roll_cake,
           public.br_norm2(a.alias) AS nn
    FROM public.items i
    JOIN public.item_categories ic ON ic.id = i.category_id
    CROSS JOIN LATERAL unnest(string_to_array(i.name || ',' || COALESCE(i.rista_names, ''), ',')) AS a(alias)
    WHERE ic.brand_id = v_brand AND ic.is_flavour AND btrim(a.alias) <> ''
  ),
  key_resolved AS (
    SELECT kn.k,
           CASE WHEN m.sales_key IS NOT NULL THEN m.item_id ELSE auto_f.fid END AS fid,
           CASE WHEN m.sales_key IS NOT NULL THEN m.size_id
                ELSE (SELECT z.id FROM public.br_serving_sizes z
                      WHERE z.brand_id = v_brand AND z.is_active AND z.name = kn.sz_name LIMIT 1) END AS sid,
           COALESCE(m.is_ignored, false) AS ign,
           (m.sales_key IS NOT NULL) AS saved,
           kn.sz_name
    FROM key_norm kn
    LEFT JOIN LATERAL (
      SELECT f.id AS fid
      FROM flv f
      WHERE position(f.nn IN kn.norm_text) > 0
        AND (CASE WHEN COALESCE(kn.sz_name, '') LIKE '%Roll Cake%' THEN f.roll_cake ELSE NOT f.roll_cake END)
      ORDER BY length(f.nn) DESC LIMIT 1
    ) auto_f ON true
    LEFT JOIN public.br_sales_map m ON m.brand_id = v_brand AND lower(btrim(m.sales_key)) = kn.k
  ),
  key_grams AS (
    SELECT kr.k,
           kr.fid,
           CASE WHEN f.gelato THEN z.grams_gelato ELSE z.grams_ice_cream END AS each_g
    FROM key_resolved kr
    JOIN (SELECT DISTINCT flv.id, flv.gelato FROM flv) f ON f.id = kr.fid
    JOIN public.br_serving_sizes z ON z.id = kr.sid
    WHERE NOT kr.ign AND (kr.saved OR COALESCE(kr.sz_name, '') <> 'SKIP')
  )
  SELECT dl.entry_date,
         kg.fid AS item_id,
         SUM(dl.q * kg.each_g)::NUMERIC AS grams
  FROM daily_lines dl
  JOIN key_grams kg ON kg.k = dl.k
  GROUP BY dl.entry_date, kg.fid;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
GRANT EXECUTE ON FUNCTION public.br_sales_daily_flavour(UUID, DATE, DATE) TO authenticated, anon;

-- Unified Daily Report with Roll Cake 10g/0g rule & explicit 0% allowance support
DROP FUNCTION IF EXISTS public.br_daily_report(UUID, DATE);
CREATE OR REPLACE FUNCTION public.br_daily_report(p_store_id UUID, p_date DATE)
RETURNS TABLE (
  item_id UUID, code TEXT, flavour TEXT, range_name TEXT, is_gelato BOOLEAN,
  opening NUMERIC, received NUMERIC, closing NUMERIC, used NUMERIC,
  sold NUMERIC, wasted NUMERIC, gap NUMERIC, allowance NUMERIC,
  prev_closing NUMERIC, overnight_change NUMERIC, status TEXT
) AS $$
DECLARE v_brand UUID; v_has_sales BOOLEAN;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;
  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;
  SELECT EXISTS (
    SELECT 1 FROM public.daily_sales_items si JOIN public.daily_sales_summary ss ON ss.id = si.sales_summary_id
    WHERE ss.store_id = p_store_id AND ss.entry_date = p_date
  ) INTO v_has_sales;

  RETURN QUERY
  WITH flv AS (
    SELECT i.id, i.code::TEXT AS code, i.name::TEXT AS name, ic.name::TEXT AS rng,
           (ic.name ILIKE '%gelato%') AS gelato,
           (ic.name ILIKE '%roll cake%' OR i.name ILIKE '%roll cake%') AS is_roll_cake,
           COALESCE(i.allowance_percent, NULLIF(i.tasting_allowance_grams, 0), 5) AS allow_pct,
           ic.sort_order AS so
    FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id
    WHERE ic.brand_id = v_brand AND ic.is_flavour
      AND (
        i.is_active
        OR EXISTS (
          SELECT 1 FROM public.br_flavour_counts c
          WHERE c.item_id = i.id AND c.store_id = p_store_id AND c.count_date = p_date
        )
      )
  ),
  op AS (SELECT c.item_id, c.grams FROM public.br_flavour_counts c WHERE c.store_id = p_store_id AND c.count_date = p_date AND c.session = 'opening'),
  cl AS (SELECT c.item_id, c.grams FROM public.br_flavour_counts c WHERE c.store_id = p_store_id AND c.count_date = p_date AND c.session = 'closing'),
  pc AS (SELECT c.item_id, c.grams FROM public.br_flavour_counts c WHERE c.store_id = p_store_id AND c.count_date = p_date - 1 AND c.session = 'closing'),
  rec AS (
    SELECT po.item_id, SUM(CASE WHEN po.movement = 'transfer_out' THEN -po.quantity ELSE po.quantity END) AS q
    FROM public.purchase_orders po WHERE po.store_id = p_store_id AND po.entry_date = p_date GROUP BY po.item_id
  ),
  wst AS (
    SELECT dw.item_id, SUM(dw.quantity_wasted) AS q
    FROM public.daily_wastage_log dw WHERE dw.store_id = p_store_id AND dw.entry_date = p_date GROUP BY dw.item_id
  ),
  sold AS (
    SELECT l.item_id, SUM(l.grams) AS q FROM public.br_sales_lines(p_store_id, p_date, p_date) l
    WHERE l.item_id IS NOT NULL GROUP BY l.item_id
  ),
  calc AS (
    SELECT f.*, op.grams AS o, cl.grams AS c, pc.grams AS p,
           COALESCE(rec.q, 0) AS r, COALESCE(wst.q, 0) AS w, COALESCE(sold.q, 0) AS s,
           CASE
             WHEN f.is_roll_cake THEN (CASE WHEN COALESCE(sold.q, 0) > 0 THEN 10 ELSE 0 END)
             ELSE GREATEST(20, ROUND(COALESCE(sold.q, 0) * (f.allow_pct / 100.0)))
           END AS computed_allow
    FROM flv f
    LEFT JOIN op ON op.item_id = f.id LEFT JOIN cl ON cl.item_id = f.id LEFT JOIN pc ON pc.item_id = f.id
    LEFT JOIN rec ON rec.item_id = f.id LEFT JOIN wst ON wst.item_id = f.id LEFT JOIN sold ON sold.item_id = f.id
  )
  SELECT c.id, c.code, c.name, c.rng, c.gelato,
         c.o, c.r, c.c,
         CASE WHEN c.o IS NOT NULL AND c.c IS NOT NULL THEN c.o + c.r - c.c END,
         c.s, c.w,
         CASE WHEN c.o IS NOT NULL AND c.c IS NOT NULL THEN c.o + c.r - c.c - c.s - c.w END,
         c.computed_allow, c.p,
         CASE WHEN c.o IS NOT NULL AND c.p IS NOT NULL THEN c.o - c.p END,
         (CASE
            WHEN c.o IS NULL OR c.c IS NULL THEN 'NOT_COUNTED'
            WHEN NOT v_has_sales THEN 'NO_SALES'
            WHEN c.o + c.r - c.c - c.s - c.w > c.computed_allow THEN 'OVER'
            WHEN c.o + c.r - c.c - c.s - c.w < -c.computed_allow - 50 THEN 'CHECK'
            ELSE 'OK'
          END)::TEXT
  FROM calc c
  ORDER BY c.so, c.name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
GRANT EXECUTE ON FUNCTION public.br_daily_report(UUID, DATE) TO authenticated, anon;

-- Unified Period Report with Roll Cake 10g/0g rule & explicit 0% allowance support
DROP FUNCTION IF EXISTS public.br_period_report(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.br_period_report(p_store_id UUID, p_from DATE, p_to DATE)
RETURNS TABLE (
  item_id UUID, code TEXT, flavour TEXT, range_name TEXT, is_gelato BOOLEAN,
  opening NUMERIC, opening_date DATE, opening_session TEXT,
  received NUMERIC, received_boxes NUMERIC,
  closing NUMERIC, closing_date DATE, closing_session TEXT,
  used NUMERIC, sold NUMERIC, wasted NUMERIC, expected_closing NUMERIC,
  gap NUMERIC, allowance NUMERIC, status TEXT
) AS $$
DECLARE
  v_brand UUID;
  v_has_sales BOOLEAN;
  v_days INTEGER;
  v_base_floor NUMERIC;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_view_store(p_store_id) THEN
    RAISE EXCEPTION 'Not allowed to view this store';
  END IF;

  SELECT s.brand_id INTO v_brand FROM public.stores s WHERE s.id = p_store_id;
  v_days := GREATEST(1, (p_to - p_from + 1));

  v_base_floor := CASE
    WHEN v_days <= 1 THEN 20
    WHEN v_days <= 7 THEN ROUND(20 + ((v_days - 1) * (20.0 / 6.0)))
    WHEN v_days <= 15 THEN ROUND(40 + ((v_days - 7) * (20.0 / 8.0)))
    ELSE ROUND(60 + LEAST(20.0, (v_days - 15) * 1.33))
  END;

  SELECT EXISTS (
    SELECT 1 FROM public.daily_sales_items si
    JOIN public.daily_sales_summary ss ON ss.id = si.sales_summary_id
    WHERE ss.store_id = p_store_id AND ss.entry_date BETWEEN p_from AND p_to
  ) INTO v_has_sales;

  RETURN QUERY
  WITH flv AS (
    SELECT i.id, i.code::TEXT AS code, i.name::TEXT AS name, ic.name::TEXT AS rng,
           (ic.name ILIKE '%gelato%') AS gelato,
           (ic.name ILIKE '%roll cake%' OR i.name ILIKE '%roll cake%') AS is_roll_cake,
           COALESCE(i.allowance_percent, NULLIF(i.tasting_allowance_grams, 0), 5) AS allow_pct,
           ic.sort_order AS so
    FROM public.items i JOIN public.item_categories ic ON ic.id = i.category_id
    WHERE ic.brand_id = v_brand AND ic.is_flavour
      AND (
        i.is_active
        OR EXISTS (
          SELECT 1 FROM public.br_flavour_counts c
          WHERE c.item_id = i.id AND c.store_id = p_store_id AND c.count_date BETWEEN p_from AND p_to
        )
      )
  ),
  op_raw AS (
    SELECT DISTINCT ON (c.item_id)
      c.item_id, c.grams, c.count_date, c.session::TEXT AS session
    FROM public.br_flavour_counts c
    WHERE c.store_id = p_store_id AND c.count_date >= p_from - 2 AND c.count_date <= p_to
    ORDER BY c.item_id,
             (CASE
                WHEN c.count_date = p_from AND c.session = 'opening' THEN 1
                WHEN c.count_date = p_from - 1 AND c.session = 'closing' THEN 2
                WHEN c.count_date = p_from AND c.session = 'closing' THEN 3
                WHEN c.count_date >= p_from THEN 4
                ELSE 5
              END),
             c.count_date ASC
  ),
  cl_raw AS (
    SELECT DISTINCT ON (c.item_id)
      c.item_id, c.grams, c.count_date, c.session::TEXT AS session
    FROM public.br_flavour_counts c
    WHERE c.store_id = p_store_id AND c.count_date <= p_to
    ORDER BY c.item_id,
             (CASE
                WHEN c.count_date = p_to AND c.session = 'closing' THEN 1
                WHEN c.count_date = p_to AND c.session = 'opening' THEN 2
                ELSE 3
              END),
             c.count_date DESC
  ),
  rec AS (
    SELECT po.item_id,
           SUM(CASE WHEN po.movement = 'transfer_out' THEN -po.quantity ELSE po.quantity END) AS q,
           SUM(CASE WHEN po.movement = 'transfer_out' THEN -COALESCE(po.boxes, 0) ELSE COALESCE(po.boxes, 0) END) AS b
    FROM public.purchase_orders po
    WHERE po.store_id = p_store_id AND po.entry_date BETWEEN p_from AND p_to
    GROUP BY po.item_id
  ),
  wst AS (
    SELECT dw.item_id, SUM(dw.quantity_wasted) AS q
    FROM public.daily_wastage_log dw
    WHERE dw.store_id = p_store_id AND dw.entry_date BETWEEN p_from AND p_to
    GROUP BY dw.item_id
  ),
  sold AS (
    SELECT l.item_id, SUM(l.grams) AS q
    FROM public.br_sales_lines(p_store_id, p_from, p_to) l
    WHERE l.item_id IS NOT NULL
    GROUP BY l.item_id
  ),
  calc AS (
    SELECT f.*,
           op.grams AS o, op.count_date AS od, op.session AS os,
           cl.grams AS c, cl.count_date AS cd, cl.session AS cs,
           COALESCE(rec.q, 0) AS r, COALESCE(rec.b, 0) AS rb,
           COALESCE(wst.q, 0) AS w,
           COALESCE(sold.q, 0) AS s,
           CASE
             WHEN f.is_roll_cake THEN (CASE WHEN COALESCE(sold.q, 0) > 0 THEN 10 ELSE 0 END)
             ELSE GREATEST(v_base_floor, ROUND(COALESCE(sold.q, 0) * (f.allow_pct / 100.0)))
           END AS computed_allow
    FROM flv f
    LEFT JOIN op_raw op ON op.item_id = f.id
    LEFT JOIN cl_raw cl ON cl.item_id = f.id
    LEFT JOIN rec ON rec.item_id = f.id
    LEFT JOIN wst ON wst.item_id = f.id
    LEFT JOIN sold ON sold.item_id = f.id
  )
  SELECT c.id, c.code, c.name, c.rng, c.gelato,
         c.o, c.od, c.os,
         c.r, c.rb,
         c.c, c.cd, c.cs,
         CASE WHEN c.o IS NOT NULL AND c.c IS NOT NULL THEN c.o + c.r - c.c END,
         c.s, c.w,
         CASE WHEN c.o IS NOT NULL THEN c.o + c.r - c.s - c.w END,
         CASE WHEN c.o IS NOT NULL AND c.c IS NOT NULL THEN c.o + c.r - c.c - c.s - c.w END,
         c.computed_allow,
         (CASE
            WHEN c.o IS NULL OR c.c IS NULL THEN 'NOT_COUNTED'
            WHEN NOT v_has_sales THEN 'NO_SALES'
            WHEN c.o + c.r - c.c - c.s - c.w > c.computed_allow THEN 'OVER'
            WHEN c.o + c.r - c.c - c.s - c.w < -c.computed_allow - 50 THEN 'CHECK'
            ELSE 'OK'
          END)::TEXT
  FROM calc c
  ORDER BY c.so, c.name;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;
GRANT EXECUTE ON FUNCTION public.br_period_report(UUID, DATE, DATE) TO authenticated, anon;
