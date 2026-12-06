-- =====================================================================
-- 046_br_bulk_tubs.sql
-- Individual Baskin Robbins ice cream & gelato bulk tub weight tracking:
--   - Tracks each physical bulk tub's machine (gross) weight written on box
--   - Auto-deducts 130 g box tare to compute exact net_grams & fill variance
--   - Supports Fresh Open (0 g wastage) and Box Transfer (30 g auto-wastage)
--   - Supports Audit Baseline seeding (weigh existing freezer bulks)
--   - Snapshots sealed_grams on br_flavour_counts so historical reports stay frozen
-- Safe to run multiple times (idempotent).
-- =====================================================================

-- 1. Add 'box_transfer' to wastage_reason enum
ALTER TYPE public.wastage_reason ADD VALUE IF NOT EXISTS 'box_transfer';

-- 2. Create br_bulk_tubs table
CREATE TABLE IF NOT EXISTS public.br_bulk_tubs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  purchase_order_id UUID REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'delivery' CHECK (source IN ('delivery', 'transfer_in', 'audit_baseline')),
  received_date DATE NOT NULL,
  gross_grams NUMERIC NOT NULL CHECK (gross_grams > 0),
  tare_grams NUMERIC NOT NULL DEFAULT 130 CHECK (tare_grams >= 0),
  net_grams NUMERIC NOT NULL CHECK (net_grams >= 0),
  standard_grams NUMERIC NOT NULL DEFAULT 2250,
  fill_variance_grams NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sealed' CHECK (status IN ('sealed', 'open', 'finished', 'transferred_out')),
  opened_date DATE,
  opened_at TIMESTAMPTZ,
  opened_mode TEXT CHECK (opened_mode IN ('fresh', 'transfer')),
  opened_by_staff_id UUID REFERENCES public.staff_members(id) ON DELETE SET NULL,
  opened_by_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  wastage_log_id UUID REFERENCES public.daily_wastage_log(id) ON DELETE SET NULL,
  finished_at TIMESTAMPTZ,
  transferred_out_date DATE,
  received_by_staff_id UUID REFERENCES public.staff_members(id) ON DELETE SET NULL,
  submitted_by_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_br_bulk_tubs_store_item_status
  ON public.br_bulk_tubs (store_id, item_id, status);

CREATE INDEX IF NOT EXISTS idx_br_bulk_tubs_store_received
  ON public.br_bulk_tubs (store_id, received_date DESC);

CREATE INDEX IF NOT EXISTS idx_br_bulk_tubs_po
  ON public.br_bulk_tubs (purchase_order_id)
  WHERE purchase_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_br_bulk_tubs_store_opened
  ON public.br_bulk_tubs (store_id, opened_date DESC)
  WHERE opened_date IS NOT NULL;

-- 3. Snapshot exact sealed grams on br_flavour_counts
ALTER TABLE public.br_flavour_counts
  ADD COLUMN IF NOT EXISTS sealed_grams NUMERIC;

-- 4. Enable RLS on br_bulk_tubs
ALTER TABLE public.br_bulk_tubs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "View br_bulk_tubs for accessed stores" ON public.br_bulk_tubs;
DROP POLICY IF EXISTS "Editors manage br_bulk_tubs" ON public.br_bulk_tubs;
DROP POLICY IF EXISTS "Store inserts br_bulk_tubs" ON public.br_bulk_tubs;
DROP POLICY IF EXISTS "Store updates br_bulk_tubs" ON public.br_bulk_tubs;
DROP POLICY IF EXISTS "Store deletes today br_bulk_tubs" ON public.br_bulk_tubs;

CREATE POLICY "View br_bulk_tubs for accessed stores" ON public.br_bulk_tubs
  FOR SELECT USING (public.can_view_store(store_id));

CREATE POLICY "Editors manage br_bulk_tubs" ON public.br_bulk_tubs
  FOR ALL
  USING (public.can_edit_store(store_id))
  WITH CHECK (public.can_edit_store(store_id));

CREATE POLICY "Store inserts br_bulk_tubs" ON public.br_bulk_tubs
  FOR INSERT
  WITH CHECK (public.store_can_write(store_id, received_date));

-- Store staff must be able to open a sealed tub that was received on an earlier date,
-- or undo an opening made during the current shift.
CREATE POLICY "Store updates br_bulk_tubs" ON public.br_bulk_tubs
  FOR UPDATE
  USING (public.has_store_access(store_id))
  WITH CHECK (public.has_store_access(store_id));

CREATE POLICY "Store deletes today br_bulk_tubs" ON public.br_bulk_tubs
  FOR DELETE
  USING (public.store_can_write(store_id, received_date) AND received_date = public.business_date());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.br_bulk_tubs TO authenticated;
