'use client'

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

export type ActiveStore = { id: string; name: string; code: string; brand_id: string; rista_branch_name?: string | null }
export type MyProfile = { id: string; role: 'store' | 'admin' | 'super_admin'; full_name: string | null; store_access: string[] | null; can_edit?: boolean; can_manage_staff?: boolean }

const KEY = 'selectedStore'

export function canViewStore(profile: Pick<MyProfile, 'role' | 'store_access'> | null | undefined, storeId?: string | null): boolean {
  if (!profile) return false
  if (profile.role === 'super_admin') return true
  const access = profile.store_access || []
  if (profile.role === 'admin') {
    if (access.length === 0) return true
    return storeId ? access.includes(storeId) : true
  }
  return Boolean(storeId && access.includes(storeId))
}

export function canEditStore(profile: Pick<MyProfile, 'role' | 'store_access' | 'can_edit'> | null | undefined, storeId?: string | null): boolean {
  if (!profile) return false
  if (profile.role === 'super_admin') return true
  if (profile.role === 'admin' && Boolean(profile.can_edit)) {
    const access = profile.store_access || []
    if (access.length === 0) return true
    return storeId ? access.includes(storeId) : true
  }
  return false
}

export function filterStoresForProfile<T extends { id: string }>(
  stores: T[],
  profile: Pick<MyProfile, 'role' | 'store_access'> | null | undefined
): T[] {
  if (!profile) return stores
  const access = profile.store_access || []
  if (profile.role === 'store') return stores.filter(s => access.includes(s.id))
  if (profile.role === 'admin' && access.length > 0) return stores.filter(s => access.includes(s.id))
  return stores
}

/**
 * Single source of truth for "which store am I working on".
 * - Only returns stores the user can actually access (RLS enforces this too).
 * - Reacts when the header store selector changes.
 */
export function useActiveStore() {
  const [supabase] = useState(() => createClient())
  const [profile, setProfile] = useState<MyProfile | null>(null)
  const [stores, setStores] = useState<ActiveStore[]>([])
  const [store, setStore] = useState<ActiveStore | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { setLoading(false); return }

    // Note: falls back gracefully if migrations 004 / 047 have not been run yet
    let { data: prof, error: profErr } = await supabase.from('profiles').select('id, role, full_name, store_access, can_edit, can_manage_staff').eq('id', user.id).single()
    if (profErr) ({ data: prof, error: profErr } = await supabase.from('profiles').select('id, role, full_name, store_access, can_edit').eq('id', user.id).single())
    if (profErr) ({ data: prof } = await supabase.from('profiles').select('id, role, full_name, store_access').eq('id', user.id).single())
    const withBranch = await supabase.from('stores').select('id, name, code, brand_id, rista_branch_name').eq('is_active', true).order('name')
    let storeRows: unknown[] | null = withBranch.data
    if (withBranch.error) storeRows = (await supabase.from('stores').select('id, name, code, brand_id').eq('is_active', true).order('name')).data

    const p = prof as MyProfile | null
    const list = filterStoresForProfile((storeRows || []) as ActiveStore[], p)

    const saved = typeof window !== 'undefined' ? localStorage.getItem(KEY) : null
    const chosen = list.find(s => s.id === saved) || list[0] || null
    if (chosen && typeof window !== 'undefined') localStorage.setItem(KEY, chosen.id)

    setProfile(p)
    setStores(list)
    setStore(chosen)
    setLoading(false)
  }, [supabase])

  useEffect(() => {
    load()
    const onChange = () => load()
    window.addEventListener('storeChange', onChange)
    return () => window.removeEventListener('storeChange', onChange)
  }, [load])

  const selectStore = useCallback((id: string) => {
    localStorage.setItem(KEY, id)
    window.dispatchEvent(new Event('storeChange'))
  }, [])

  return { supabase, profile, stores, store, loading, selectStore, reload: load }
}
