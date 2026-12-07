-- =====================================================================
-- 047_admin_manage_staff_permission.sql
-- Add a dedicated per-admin `can_manage_staff` permission so Super Admins
-- can grant specific Admins the ability to create/edit/delete store staff
-- members and assign them to stores independently of `can_edit`.
-- Safe to run multiple times (idempotent).
-- =====================================================================

-- 1. Add can_manage_staff column to profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS can_manage_staff BOOLEAN NOT NULL DEFAULT false;

-- Preserve existing behavior for Super Admins and Admins who already have edit access
UPDATE public.profiles
SET can_manage_staff = true
WHERE role = 'super_admin'
   OR (role = 'admin' AND can_edit = true);

-- 2. Protect can_manage_staff from self-elevation in protect_profile_privileges()
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER AS $$
BEGIN
  -- Service role (server-side admin API) and super admins may change anything
  IF auth.uid() IS NULL OR public.is_super_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.store_access IS DISTINCT FROM OLD.store_access
     OR NEW.is_active IS DISTINCT FROM OLD.is_active
     OR NEW.can_edit IS DISTINCT FROM OLD.can_edit
     OR NEW.can_manage_staff IS DISTINCT FROM OLD.can_manage_staff THEN
    RAISE EXCEPTION 'Not allowed to change role, store access or permissions';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 3. Helper function checking whether the current user can manage staff for a store
CREATE OR REPLACE FUNCTION public.can_manage_staff_for_store(check_store_id UUID) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active
      AND (
        p.role = 'super_admin'
        OR (
          p.role = 'admin'
          AND p.can_manage_staff = true
          AND (
            p.store_access IS NULL
            OR cardinality(p.store_access) = 0
            OR check_store_id = ANY(p.store_access)
          )
        )
      )
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- 4. Update staff_members write RLS policies to use can_manage_staff_for_store()
DROP POLICY IF EXISTS "Editors manage staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Editors insert staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Editors update staff_members" ON public.staff_members;
DROP POLICY IF EXISTS "Editors delete staff_members" ON public.staff_members;

CREATE POLICY "Editors insert staff_members" ON public.staff_members
  FOR INSERT WITH CHECK (
    cardinality(store_ids) > 0
    AND NOT EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE NOT public.can_manage_staff_for_store(sid)
    )
  );

CREATE POLICY "Editors update staff_members" ON public.staff_members
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_manage_staff_for_store(sid)
    )
    OR public.can_manage_staff_for_store(store_id)
  ) WITH CHECK (
    cardinality(store_ids) > 0
    AND EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_manage_staff_for_store(sid)
    )
  );

CREATE POLICY "Editors delete staff_members" ON public.staff_members
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM unnest(store_ids) AS sid
      WHERE public.can_manage_staff_for_store(sid)
    )
    OR public.can_manage_staff_for_store(store_id)
  );
