-- =====================================================================
-- 040_weekly_discount_reports.sql
-- Weekly (Monday-Sunday) Rista "Discounts By Transaction" breakup
-- for all Baskin Robbins & 99 Pancakes stores, with category breakdown
-- and personal/relatives discount audit details.
-- Safe to re-run (idempotent).
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.weekly_discount_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  week_end DATE NOT NULL,
  file_name TEXT,
  total_discount NUMERIC NOT NULL DEFAULT 0,
  swiggy_discount NUMERIC NOT NULL DEFAULT 0,
  zomato_discount NUMERIC NOT NULL DEFAULT 0,
  student_discount NUMERIC NOT NULL DEFAULT 0,
  brand_promo_discount NUMERIC NOT NULL DEFAULT 0,
  voucher_loyalty_discount NUMERIC NOT NULL DEFAULT 0,
  personal_relatives_discount NUMERIC NOT NULL DEFAULT 0,
  other_discount NUMERIC NOT NULL DEFAULT 0,
  transaction_count INTEGER NOT NULL DEFAULT 0,
  code_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb,
  personal_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  student_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  daily_totals JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitted_by_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (week_end = week_start + 6),
  UNIQUE (store_id, week_start)
);

CREATE INDEX IF NOT EXISTS weekly_discount_reports_lookup
  ON public.weekly_discount_reports(store_id, week_start DESC);

ALTER TABLE public.weekly_discount_reports ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_weekly_discount_reports_updated_at ON public.weekly_discount_reports;
CREATE TRIGGER update_weekly_discount_reports_updated_at
  BEFORE UPDATE ON public.weekly_discount_reports
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS "View weekly discount reports" ON public.weekly_discount_reports;
CREATE POLICY "View weekly discount reports" ON public.weekly_discount_reports
  FOR SELECT
  USING (public.is_super_admin() OR public.is_admin() OR public.has_store_access(store_id));

DROP POLICY IF EXISTS "Store writes weekly discount reports" ON public.weekly_discount_reports;
CREATE POLICY "Store writes weekly discount reports" ON public.weekly_discount_reports
  FOR ALL
  USING (public.is_super_admin() OR public.is_admin() OR public.has_store_access(store_id))
  WITH CHECK (public.is_super_admin() OR public.is_admin() OR public.has_store_access(store_id));
