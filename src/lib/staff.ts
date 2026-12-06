import type { SupabaseClient } from '@supabase/supabase-js';

export interface ActiveStaffOption {
  id: string;
  name: string;
}

/**
 * Returns the deduplicated list of store IDs assigned to a staff member,
 * falling back to legacy `store_id` when `store_ids` is empty or absent.
 */
export function getStaffStoreIds(staff: { store_id?: string | null; store_ids?: string[] | null }): string[] {
  const arr = Array.isArray(staff.store_ids) ? staff.store_ids.filter(Boolean) : [];
  if (arr.length > 0) return Array.from(new Set(arr));
  return staff.store_id ? [staff.store_id] : [];
}

/**
 * Fetch active staff members assigned to a specific store.
 * Uses `store_ids` array containment (multi-store) and falls back to legacy
 * `store_id` equality if migration 045_staff_multi_store.sql hasn't been applied yet.
 */
export async function fetchStoreStaff(
  supabase: SupabaseClient,
  storeId: string
): Promise<ActiveStaffOption[]> {
  const { data, error } = await supabase
    .from('staff_members')
    .select('id, name')
    .contains('store_ids', [storeId])
    .eq('is_active', true)
    .order('name');

  if (!error) {
    return (data || []) as ActiveStaffOption[];
  }

  const fallback = await supabase
    .from('staff_members')
    .select('id, name')
    .eq('store_id', storeId)
    .eq('is_active', true)
    .order('name');

  return (fallback.data || []) as ActiveStaffOption[];
}
