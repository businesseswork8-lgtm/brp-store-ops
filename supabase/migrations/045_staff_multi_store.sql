-- =====================================================================
-- 045_staff_multi_store.sql
-- Allow a staff member to be assigned to multiple stores via store_ids UUID[]
-- while keeping legacy store_id synced to store_ids[1] for compatibility.
-- Safe to run multiple times (idempotent).
-- =====================================================================

-- 1. Add store_ids array column
ALTER TABLE public.staff_members
  ADD COLUMN IF NOT EXISTS store_ids UUID[] NOT NULL DEFAULT '{}'::uuid[];

-- 2. Backfill existing staff_members rows from store_id
UPDATE public.staff_members
SET store_ids = ARRAY[store_id]
WHERE (store_ids IS NULL OR cardinality(store_ids) = 0)
  AND store_id IS NOT NULL;

-- Ensure store_id is always included in store_ids if somehow missing
UPDATE public.staff_members
SET store_ids = array_prepend(store_id, store_ids)
WHERE store_id IS NOT NULL
  AND NOT (store_id = ANY(store_ids));

-- 3. GIN index for fast store_ids @> ARRAY[store_id] lookups
CREATE INDEX IF NOT EXISTS idx_staff_members_store_ids
  ON public.staff_members USING GIN (store_ids);

-- 4. Keep store_id and store_ids synchronized on INSERT / UPDATE
CREATE OR REPLACE FUNCTION public.sync_staff_member_stores()
RETURNS TRIGGER AS $$
DECLARE
  v_clean UUID[];
BEGIN
  -- Deduplicate and drop NULLs while preserving order
  SELECT COALESCE(array_agg(sid ORDER BY first_ord), '{}'::uuid[])
  INTO v_clean
  FROM (
    SELECT sid, min(ord) AS first_ord
    FROM unnest(COALESCE(NEW.store_ids, '{}'::uuid[])) WITH ORDINALITY AS t(sid, ord)
    WHERE sid IS NOT NULL
    GROUP BY sid
  ) dedup;

  -- If store_ids wasn't provided, fall back to store_id
  IF cardinality(v_clean) = 0 AND NEW.store_id IS NOT NULL THEN
    v_clean := ARRAY[NEW.store_id];
  END IF;

  IF cardinality(v_clean) = 0 THEN
    RAISE EXCEPTION 'Staff member must be assigned to at least one store.';
  END IF;

  NEW.store_ids := v_clean;
  -- Keep primary store_id in sync with first assigned store
  NEW.store_id := v_clean[1];
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_staff_member_stores ON public.staff_members;
CREATE TRIGGER trg_sync_staff_member_stores
  BEFORE INSERT OR UPDATE ON public.staff_members
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_staff_member_stores();

-- 5. Update RLS policies on staff_members to evaluate store_ids array
DROP POLICY IF EXISTS "View staff for accessed stores" ON public.staff_members;
DROP POLICY IF EXISTS "Editors manage staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Editors insert staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Editors update staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Editors delete staff_members" ON public.staff_members;

CREATE POLICY "View staff for accessed stores" ON public.staff_members
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_view_store(sid)
    )
    OR public.can_view_store(store_id)
  );

CREATE POLICY "Editors insert staff_members" ON public.staff_members
  FOR INSERT WITH CHECK (
    cardinality(store_ids) > 0
    AND NOT EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE NOT public.can_edit_store(sid)
    )
  );

CREATE POLICY "Editors update staff_members" ON public.staff_members
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_edit_store(sid)
    )
    OR public.can_edit_store(store_id)
  ) WITH CHECK (
    cardinality(store_ids) > 0
    AND EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_edit_store(sid)
    )
  );

CREATE POLICY "Editors delete staff_members" ON public.staff_members
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_edit_store(sid)
    )
    OR public.can_edit_store(store_id)
  );
