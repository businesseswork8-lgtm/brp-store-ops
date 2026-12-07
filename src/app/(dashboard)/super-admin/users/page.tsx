'use client';

import React, { useState, useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import { getStaffStoreIds } from '@/lib/staff';
import styles from './users.module.css';

interface Brand {
  id: string;
  name: string;
  code: string;
}

interface Store {
  id: string;
  brand_id: string;
  name: string;
  code: string;
  location: string | null;
  rista_branch_name: string | null;
  is_active: boolean;
  brands?: { name: string };
}

interface StaffMember {
  id: string;
  name: string;
  store_id: string;
  store_ids?: string[];
  is_active: boolean;
  created_at: string;
  stores?: { name: string; code: string };
}

interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: string;
  store_access: string[];
  is_active: boolean;
  can_edit?: boolean;
  can_manage_staff?: boolean;
  created_at: string;
}

export default function UserAndStaffManagementPage() {
  const [supabase] = useState(() => createClient());
  const [myId, setMyId] = useState<string | null>(null);
  const [myProfile, setMyProfile] = useState<{ id: string; role: string; can_edit?: boolean; can_manage_staff?: boolean; store_access?: string[] | null } | null>(null);

  const [activeTab, setActiveTab] = useState<'staff' | 'users' | 'stores'>('staff');
  const [brands, setBrands] = useState<Brand[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [userProfiles, setUserProfiles] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);

  const isSuperAdmin = myProfile?.role === 'super_admin';
  const canManageStaff =
    isSuperAdmin ||
    (myProfile?.role === 'admin' &&
      (typeof myProfile?.can_manage_staff === 'boolean'
        ? myProfile.can_manage_staff
        : Boolean(myProfile?.can_edit)));

  // Search filter
  const [search, setSearch] = useState('');
  const [selectedStoreFilter, setSelectedStoreFilter] = useState('all');

  // Staff Member Add Form
  const [isAddingStaff, setIsAddingStaff] = useState(false);
  const [newStaff, setNewStaff] = useState({
    name: '',
    store_ids: [] as string[],
  });

  // Staff Member Edit Mode
  const [editingStaffId, setEditingStaffId] = useState<string | null>(null);
  const [editStaffForm, setEditStaffForm] = useState<{ name: string; store_ids: string[]; hiddenStoreIds: string[] }>({
    name: '',
    store_ids: [],
    hiddenStoreIds: [],
  });

  // User Profile Add Form
  const [isAddingUser, setIsAddingUser] = useState(false);
  const [newUser, setNewUser] = useState({
    full_name: '',
    email: '',
    password: '',
    role: 'store',
    store_access: [] as string[],
    can_edit: false,
    can_manage_staff: false,
  });
  const [showNewUserPassword, setShowNewUserPassword] = useState(false);


  // User Profile Edit Mode
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editUserForm, setEditUserForm] = useState<{ full_name: string; role: string; store_access: string[]; can_edit: boolean; can_manage_staff: boolean }>({
    full_name: '',
    role: 'store',
    store_access: [],
    can_edit: false,
    can_manage_staff: false,
  });

  // Store Add / Edit State
  const [isAddingStore, setIsAddingStore] = useState(false);
  const [newStore, setNewStore] = useState({
    brand_id: '',
    name: '',
    code: '',
    location: '',
    rista_branch_name: '',
  });
  const [editingStoreId, setEditingStoreId] = useState<string | null>(null);
  const [editStoreForm, setEditStoreForm] = useState({
    brand_id: '',
    name: '',
    code: '',
    location: '',
    rista_branch_name: '',
    is_active: true,
  });

  useEffect(() => {
    fetchData();
  }, []);

  async function fetchData() {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    setMyId(user?.id || null);

    let currentProfile: { id: string; role: string; can_edit?: boolean; can_manage_staff?: boolean; store_access?: string[] | null } | null = null;
    if (user) {
      let { data: prof, error: profErr } = await supabase
        .from('profiles')
        .select('id, role, can_edit, can_manage_staff, store_access')
        .eq('id', user.id)
        .single();
      if (profErr && /can_manage_staff/i.test(profErr.message)) {
        ({ data: prof } = await supabase
          .from('profiles')
          .select('id, role, can_edit, store_access')
          .eq('id', user.id)
          .single());
      }
      if (prof) {
        currentProfile = prof;
        setMyProfile(prof);
        if (prof.role !== 'super_admin') {
          setActiveTab('staff');
        }
      }
    }

    const superAdmin = currentProfile?.role === 'super_admin';

    const [storesRes, staffRes, brandsRes, profilesRes] = await Promise.all([
      supabase.from('stores').select('id, brand_id, name, code, location, rista_branch_name, is_active, brands(name)').order('name'),
      supabase.from('staff_members').select('*, stores(name, code)').order('name'),
      superAdmin
        ? supabase.from('brands').select('id, name, code').order('name')
        : Promise.resolve({ data: null }),
      superAdmin
        ? supabase.from('profiles').select('*').order('created_at', { ascending: false })
        : Promise.resolve({ data: null }),
    ]);

    if (brandsRes.data) {
      setBrands(brandsRes.data as Brand[]);
      if (brandsRes.data.length > 0 && !newStore.brand_id) {
        setNewStore(prev => ({ ...prev, brand_id: prev.brand_id || brandsRes.data[0].id }));
      }
    }
    if (storesRes.data) {
      setStores(storesRes.data as unknown as Store[]);
      if (storesRes.data.length > 0) {
        setNewStaff(prev => ({
          ...prev,
          store_ids: prev.store_ids.length > 0 ? prev.store_ids : [storesRes.data[0].id],
        }));
      }
    }
    if (staffRes.data) setStaffList(staffRes.data as StaffMember[]);
    if (profilesRes.data) setUserProfiles(profilesRes.data as UserProfile[]);

    setLoading(false);
  }

  // --- STAFF MEMBER HANDLERS ---
  function toggleNewStaffStore(storeId: string) {
    setNewStaff(prev => {
      const exists = prev.store_ids.includes(storeId);
      return {
        ...prev,
        store_ids: exists
          ? prev.store_ids.filter(id => id !== storeId)
          : [...prev.store_ids, storeId],
      };
    });
  }

  function toggleEditStaffStore(storeId: string) {
    setEditStaffForm(prev => {
      const exists = prev.store_ids.includes(storeId);
      return {
        ...prev,
        store_ids: exists
          ? prev.store_ids.filter(id => id !== storeId)
          : [...prev.store_ids, storeId],
      };
    });
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = newStaff.name.trim();
    if (!trimmedName) return;
    if (newStaff.store_ids.length === 0) {
      alert('Please select at least one store for this staff member.');
      return;
    }

    let { error } = await supabase.from('staff_members').insert({
      name: trimmedName,
      store_id: newStaff.store_ids[0],
      store_ids: newStaff.store_ids,
      is_active: true,
    });

    // Fallback if migration 045_staff_multi_store.sql hasn't been applied yet
    if (error && /store_ids/i.test(error.message)) {
      if (newStaff.store_ids.length > 1) {
        alert('Multi-store staff assignment requires running database migration 045_staff_multi_store.sql in Supabase first.');
        return;
      }
      ({ error } = await supabase.from('staff_members').insert({
        name: trimmedName,
        store_id: newStaff.store_ids[0],
        is_active: true,
      }));
    }

    if (!error) {
      setIsAddingStaff(false);
      setNewStaff({ name: '', store_ids: stores[0]?.id ? [stores[0].id] : [] });
      fetchData();
    } else {
      alert('Error adding staff member: ' + error.message);
    }
  }

  async function handleToggleStaffActive(staff: StaffMember) {
    const { error } = await supabase
      .from('staff_members')
      .update({ is_active: !staff.is_active })
      .eq('id', staff.id);

    if (!error) fetchData();
    else alert('Could not update staff member: ' + error.message);
  }

  async function handleDeleteStaff(staff: StaffMember) {
    if (!confirm(`Delete "${staff.name}"? This cannot be undone.`)) return;
    const { error } = await supabase
      .from('staff_members')
      .delete()
      .eq('id', staff.id);

    if (!error) fetchData();
    else alert('Could not delete staff member: ' + error.message);
  }

  async function handleSaveStaffEdit(staffId: string) {
    const trimmedName = editStaffForm.name.trim();
    if (!trimmedName) {
      alert('Staff name is required.');
      return;
    }
    const finalStoreIds = Array.from(new Set([...editStaffForm.store_ids, ...editStaffForm.hiddenStoreIds]));
    if (finalStoreIds.length === 0) {
      alert('A staff member must be assigned to at least one store.');
      return;
    }

    let { error } = await supabase
      .from('staff_members')
      .update({
        name: trimmedName,
        store_id: finalStoreIds[0],
        store_ids: finalStoreIds,
      })
      .eq('id', staffId);

    // Fallback if migration 045_staff_multi_store.sql hasn't been applied yet
    if (error && /store_ids/i.test(error.message)) {
      if (finalStoreIds.length > 1) {
        alert('Multi-store staff assignment requires running database migration 045_staff_multi_store.sql in Supabase first.');
        return;
      }
      ({ error } = await supabase
        .from('staff_members')
        .update({
          name: trimmedName,
          store_id: finalStoreIds[0],
        })
        .eq('id', staffId));
    }

    if (!error) {
      setEditingStaffId(null);
      fetchData();
    } else {
      alert('Could not save staff member: ' + error.message);
    }
  }

  // --- USER PROFILE HANDLERS ---
  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    if (!newUser.email || !newUser.password || !newUser.full_name) return;

    // Created on the server (service-role key) so the current Super Admin stays logged in
    const res = await fetch('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: newUser.email.trim(),
        password: newUser.password,
        full_name: newUser.full_name.trim(),
        role: newUser.role,
        store_access: newUser.store_access,
        can_edit: newUser.can_edit,
        can_manage_staff: newUser.can_manage_staff,
      }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert('Could not create login: ' + (result.error || res.statusText));
      return;
    }
    setIsAddingUser(false);
    setNewUser({ full_name: '', email: '', password: '', role: 'store', store_access: [], can_edit: false, can_manage_staff: false });
    fetchData();
    alert(`Login ${newUser.email} created.`);
  }

  async function handleSetPassword(user: UserProfile) {
    const password = prompt(`New password for ${user.full_name || user.email} (at least 8 characters):`);
    if (password === null) return;
    if (password.length < 8) { alert('Password must be at least 8 characters.'); return; }
    const res = await fetch('/api/admin/users', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: user.id, password }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { alert('Could not change password: ' + (json.error || res.statusText)); return; }
    alert(`Password changed. Tell ${user.full_name || 'them'} the new password.`);
  }

  async function handleDeleteUser(user: UserProfile) {
    if (user.id === myId) {
      alert("You can't delete your own login.");
      return;
    }
    if (!confirm(`Delete login "${user.full_name || user.email}" (${user.email})? This cannot be undone.`)) return;
    const res = await fetch('/api/admin/users', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: user.id }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) alert('Could not delete login: ' + (result.error || res.statusText));
    else fetchData();
  }

  async function handleSaveUserEdit(userId: string) {
    if (editUserForm.role === 'store' && editUserForm.store_access.length !== 1) {
      alert('A store login must be linked to exactly one store.');
      return;
    }
    const current = userProfiles.find(u => u.id === userId);
    if (userId === myId && current && current.role !== editUserForm.role) {
      alert("You can't change your own role. Ask another Super Admin.");
      return;
    }
    const nextCanEdit = editUserForm.role === 'admin' ? editUserForm.can_edit : editUserForm.role === 'super_admin';
    const nextCanManageStaff = editUserForm.role === 'admin' ? editUserForm.can_manage_staff : editUserForm.role === 'super_admin';
    let { error } = await supabase
      .from('profiles')
      .update({
        full_name: editUserForm.full_name.trim(),
        role: editUserForm.role,
        store_access: editUserForm.store_access,
        can_edit: nextCanEdit,
        can_manage_staff: nextCanManageStaff,
      })
      .eq('id', userId);

    // Fallback if migration 047_admin_manage_staff_permission.sql hasn't been applied yet
    if (error && /can_manage_staff/i.test(error.message)) {
      if (editUserForm.role === 'admin' && nextCanManageStaff !== nextCanEdit) {
        alert('Setting "Can manage staff" independently requires running database migration 047_admin_manage_staff_permission.sql in Supabase first.');
        return;
      }
      ({ error } = await supabase
        .from('profiles')
        .update({
          full_name: editUserForm.full_name.trim(),
          role: editUserForm.role,
          store_access: editUserForm.store_access,
          can_edit: nextCanEdit,
        })
        .eq('id', userId));
    }

    if (!error) {
      setEditingUserId(null);
      fetchData();
    } else {
      alert('Error updating user profile: ' + error.message);
    }
  }

  function handleUserStoreAccessToggle(storeId: string) {
    setEditUserForm(prev => {
      const exists = prev.store_access.includes(storeId);
      return {
        ...prev,
        store_access: exists
          ? prev.store_access.filter(id => id !== storeId)
          : [...prev.store_access, storeId],
      };
    });
  }

  // --- STORE HANDLERS ---
  async function handleCreateStore(e: React.FormEvent) {
    e.preventDefault();
    const name = newStore.name.trim();
    const code = newStore.code.trim().toUpperCase();
    const ristaBranch = newStore.rista_branch_name.trim() || null;
    if (!newStore.brand_id || !name || !code) {
      alert('Brand, store name, and store code are required.');
      return;
    }
    const { error } = await supabase.from('stores').insert({
      brand_id: newStore.brand_id,
      name,
      code,
      location: newStore.location.trim() || null,
      rista_branch_name: ristaBranch,
      is_active: true,
    });
    if (error) {
      alert('Could not create store: ' + error.message);
      return;
    }
    setIsAddingStore(false);
    setNewStore(prev => ({ ...prev, name: '', code: '', location: '', rista_branch_name: '' }));
    window.dispatchEvent(new Event('storeChange'));
    fetchData();
  }

  async function handleSaveStoreEdit(storeId: string) {
    const name = editStoreForm.name.trim();
    const code = editStoreForm.code.trim().toUpperCase();
    if (!editStoreForm.brand_id || !name || !code) {
      alert('Brand, store name, and store code are required.');
      return;
    }
    const { error } = await supabase.from('stores').update({
      brand_id: editStoreForm.brand_id,
      name,
      code,
      location: editStoreForm.location.trim() || null,
      rista_branch_name: editStoreForm.rista_branch_name.trim() || null,
      is_active: editStoreForm.is_active,
    }).eq('id', storeId);
    if (error) {
      alert('Could not update store: ' + error.message);
      return;
    }
    setEditingStoreId(null);
    window.dispatchEvent(new Event('storeChange'));
    fetchData();
  }

  async function handleToggleStoreActive(store: Store) {
    const nextActive = !store.is_active;
    if (!nextActive && !confirm(`Pause "${store.name}"? Store staff will lose access until activated again.`)) return;
    const { error } = await supabase.from('stores').update({ is_active: nextActive }).eq('id', store.id);
    if (error) {
      alert('Could not update store status: ' + error.message);
      return;
    }
    window.dispatchEvent(new Event('storeChange'));
    fetchData();
  }

  const filteredStaff = staffList.filter(s => {
    const matchesSearch = s.name.toLowerCase().includes(search.toLowerCase());
    const matchesStore = selectedStoreFilter === 'all' || getStaffStoreIds(s).includes(selectedStoreFilter);
    return matchesSearch && matchesStore;
  });

  const filteredUsers = userProfiles.filter(u => {
    const matchesSearch = (u.full_name || '').toLowerCase().includes(search.toLowerCase()) ||
                          (u.email || '').toLowerCase().includes(search.toLowerCase());
    return matchesSearch;
  });

  const filteredStores = stores.filter(s => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [s.name, s.code, s.location, s.rista_branch_name, s.brands?.name]
      .filter(Boolean)
      .some(v => String(v).toLowerCase().includes(q));
  });

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>
            {isSuperAdmin ? 'User & Store Staff Management Console' : 'Store Staff Management'}
          </h1>
          <p style={{ color: 'var(--text-secondary)' }}>
            {isSuperAdmin
              ? 'Manage store staff roster (single or multi-store), register system login accounts, and configure stores and Rista branch mappings'
              : canManageStaff
                ? 'Manage store staff roster and assign staff members to one or more stores'
                : 'View store staff roster and their assigned stores (read-only)'}
          </p>
        </div>
        <div>
          {activeTab === 'staff' ? (
            canManageStaff && (
              <button className={styles.primaryButton} onClick={() => setIsAddingStaff(!isAddingStaff)}>
                {isAddingStaff ? 'Cancel' : '+ Add Store Staff Member'}
              </button>
            )
          ) : isSuperAdmin && activeTab === 'users' ? (
            <button className={styles.primaryButton} onClick={() => setIsAddingUser(!isAddingUser)}>
              {isAddingUser ? 'Cancel' : '+ Register System User Account'}
            </button>
          ) : isSuperAdmin ? (
            <button className={styles.primaryButton} onClick={() => setIsAddingStore(!isAddingStore)}>
              {isAddingStore ? 'Cancel' : '+ Add Store'}
            </button>
          ) : null}
        </div>
      </div>

      {/* Tab Controls */}
      <div style={{ display: 'flex', gap: '1rem', borderBottom: '1px solid var(--border-color)', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
        <button
          style={{
            padding: '0.75rem 1.5rem',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'staff' ? '3px solid var(--accent-primary)' : '3px solid transparent',
            color: activeTab === 'staff' ? 'var(--accent-primary)' : 'var(--text-secondary)',
            fontWeight: 600,
            fontSize: '1rem',
            cursor: 'pointer',
          }}
          onClick={() => setActiveTab('staff')}
        >
          🧑‍🍳 Store Staff Members ({staffList.length})
        </button>

        {isSuperAdmin && (
          <>
            <button
              style={{
                padding: '0.75rem 1.5rem',
                background: 'none',
                border: 'none',
                borderBottom: activeTab === 'users' ? '3px solid var(--accent-primary)' : '3px solid transparent',
                color: activeTab === 'users' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                fontWeight: 600,
                fontSize: '1rem',
                cursor: 'pointer',
              }}
              onClick={() => setActiveTab('users')}
            >
              🔐 Login Profiles & Permissions ({userProfiles.length})
            </button>

            <button
              style={{
                padding: '0.75rem 1.5rem',
                background: 'none',
                border: 'none',
                borderBottom: activeTab === 'stores' ? '3px solid var(--accent-primary)' : '3px solid transparent',
                color: activeTab === 'stores' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                fontWeight: 600,
                fontSize: '1rem',
                cursor: 'pointer',
              }}
              onClick={() => setActiveTab('stores')}
            >
              🏬 Stores ({stores.length})
            </button>
          </>
        )}
      </div>

      {/* --- TAB 1: STORE STAFF MEMBERS --- */}
      {activeTab === 'staff' && (
        <>
          {isAddingStaff && canManageStaff && (
            <form className={styles.card} onSubmit={handleCreateStaff} style={{ marginBottom: '1.5rem' }}>
              <h3 style={{ margin: '0 0 1rem 0' }}>Add New Store Staff Member</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Staff Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Rahul Sharma"
                    value={newStaff.name}
                    onChange={e => setNewStaff({ ...newStaff, name: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>
              </div>

              <div style={{ marginTop: '1rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Assigned Stores * (select one or more):
                  </label>
                  {stores.length > 1 && (
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }}
                        onClick={() => setNewStaff(prev => ({ ...prev, store_ids: stores.map(s => s.id) }))}
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }}
                        onClick={() => setNewStaff(prev => ({ ...prev, store_ids: [] }))}
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                  {stores.map(s => (
                    <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={newStaff.store_ids.includes(s.id)}
                        onChange={() => toggleNewStaffStore(s.id)}
                      />
                      {s.name} ({s.code}){!s.is_active ? ' (Paused)' : ''}
                    </label>
                  ))}
                </div>
              </div>

              <button type="submit" className={styles.primaryButton} style={{ marginTop: '1.25rem' }}>
                Save Staff Member
              </button>
            </form>
          )}

          {/* Filter Bar */}
          <div className={styles.filterBar} style={{ marginBottom: '1.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
            <input
              type="text"
              placeholder="Search staff members by name..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className={styles.searchInput}
              style={{ flex: 1 }}
            />
            <select
              value={selectedStoreFilter}
              onChange={e => setSelectedStoreFilter(e.target.value)}
              className={styles.selectFilter}
            >
              <option value="all">All Stores</option>
              {stores.map(s => (
                <option key={s.id} value={s.id}>{s.name}{!s.is_active ? ' (Paused)' : ''}</option>
              ))}
            </select>
          </div>

          {/* Staff Table */}
          {loading ? (
            <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading staff records...</div>
          ) : (
            <div className={styles.tableContainer}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Staff Name</th>
                    <th>Assigned Stores</th>
                    <th>Status</th>
                    {canManageStaff && <th>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredStaff.length === 0 ? (
                    <tr>
                      <td colSpan={canManageStaff ? 4 : 3} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
                        No staff members found.{canManageStaff ? ' Click "+ Add Store Staff Member" to add store workers.' : ''}
                      </td>
                    </tr>
                  ) : (
                    filteredStaff.map((staff: StaffMember) => {
                      const assignedIds = getStaffStoreIds(staff);
                      const visibleStoreIdSet = new Set(stores.map(s => s.id));
                      const visibleAssigned = assignedIds.filter(id => visibleStoreIdSet.has(id));
                      const hiddenCount = assignedIds.length - visibleAssigned.length;

                      return (
                        <tr key={staff.id}>
                          <td style={{ fontWeight: 600 }}>
                            {editingStaffId === staff.id ? (
                              <input
                                type="text"
                                value={editStaffForm.name}
                                onChange={e => setEditStaffForm({ ...editStaffForm, name: e.target.value })}
                                style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                              />
                            ) : (
                              staff.name
                            )}
                          </td>
                          <td>
                            {editingStaffId === staff.id ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                                {stores.map(s => (
                                  <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                                    <input
                                      type="checkbox"
                                      checked={editStaffForm.store_ids.includes(s.id)}
                                      onChange={() => toggleEditStaffStore(s.id)}
                                    />
                                    {s.name}{!s.is_active ? ' (Paused)' : ''}
                                  </label>
                                ))}
                                {editStaffForm.hiddenStoreIds.length > 0 && (
                                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                                    + {editStaffForm.hiddenStoreIds.length} other store{editStaffForm.hiddenStoreIds.length > 1 ? 's' : ''} (preserved)
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                                {visibleAssigned.length > 0 ? (
                                  visibleAssigned.map(sId => {
                                    const st = stores.find(s => s.id === sId);
                                    return (
                                      <span key={sId} className={styles.storeBadge}>
                                        {st ? `${st.name}${!st.is_active ? ' (Paused)' : ''}` : sId}
                                      </span>
                                    );
                                  })
                                ) : (
                                  <span className={styles.storeBadge}>{staff.stores?.name || 'Assigned Store'}</span>
                                )}
                                {hiddenCount > 0 && (
                                  <span className={styles.storeBadge} style={{ opacity: 0.75 }}>
                                    +{hiddenCount} other store{hiddenCount > 1 ? 's' : ''}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className={staff.is_active ? styles.roleSuperAdmin : styles.roleStore}>
                              {staff.is_active ? '✓ Active' : 'Inactive'}
                            </span>
                          </td>
                          {canManageStaff && (
                            <td>
                              {editingStaffId === staff.id ? (
                                <div style={{ display: 'flex', gap: '0.5rem' }}>
                                  <button className={styles.btn} onClick={() => handleSaveStaffEdit(staff.id)}>
                                    Save
                                  </button>
                                  <button className={styles.btnSecondary} onClick={() => setEditingStaffId(null)}>
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div style={{ display: 'flex', gap: '0.5rem' }}>
                                  <button
                                    className={styles.btnSecondary}
                                    onClick={() => {
                                      setEditingStaffId(staff.id);
                                      setEditStaffForm({
                                        name: staff.name,
                                        store_ids: visibleAssigned,
                                        hiddenStoreIds: assignedIds.filter(id => !visibleStoreIdSet.has(id)),
                                      });
                                    }}
                                  >
                                    Edit
                                  </button>
                                  <button className={styles.btnSecondary} onClick={() => handleToggleStaffActive(staff)}>
                                    {staff.is_active ? 'Deactivate' : 'Activate'}
                                  </button>
                                  <button
                                    className={styles.btnSecondary}
                                    style={{ color: '#dc2626', borderColor: '#fecaca' }}
                                    onClick={() => handleDeleteStaff(staff)}
                                  >
                                    Delete
                                  </button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}


      {/* --- TAB 2: SYSTEM LOGIN PROFILES --- */}
      {isSuperAdmin && activeTab === 'users' && (
        <>
          {isAddingUser && (
            <form className={styles.card} onSubmit={handleCreateUser} style={{ marginBottom: '1.5rem' }}>
              <h3 style={{ margin: '0 0 1rem 0' }}>Register New User Account</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Full Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Mithil Kothari"
                    value={newUser.full_name}
                    onChange={e => setNewUser({ ...newUser, full_name: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Email Address</label>
                  <input
                    type="email"
                    required
                    placeholder="user@brp.com"
                    value={newUser.email}
                    onChange={e => setNewUser({ ...newUser, email: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Password</label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input
                      type={showNewUserPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      placeholder="At least 8 characters"
                      value={newUser.password}
                      onChange={e => setNewUser({ ...newUser, password: e.target.value })}
                      style={{ width: '100%', padding: '0.75rem', paddingRight: '2.5rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewUserPassword(!showNewUserPassword)}
                      style={{
                        position: 'absolute',
                        right: '0.75rem',
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        fontSize: '1.1rem',
                        lineHeight: 1,
                        padding: '0.2rem',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      title={showNewUserPassword ? 'Hide password' : 'Show password'}
                    >
                      {showNewUserPassword ? '👁️' : '🙈'}
                    </button>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>System Role</label>
                  <select
                    value={newUser.role}
                    onChange={e => setNewUser({ ...newUser, role: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  >
                    <option value="store">Store</option>
                    <option value="admin">Admin</option>
                    <option value="super_admin">Super Admin</option>
                  </select>
                </div>
              </div>

              <div style={{ marginTop: '1rem' }}>
                <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.5rem', color: 'var(--text-secondary)' }}>
                  Assign Store Access Permissions:
                </label>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                  {stores.map(store => (
                    <label key={store.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={newUser.store_access.includes(store.id)}
                        onChange={() => {
                          const exists = newUser.store_access.includes(store.id);
                          setNewUser({
                            ...newUser,
                            store_access: exists
                              ? newUser.store_access.filter(id => id !== store.id)
                              : [...newUser.store_access, store.id],
                          });
                        }}
                      />
                      {store.name}{!store.is_active ? ' (Paused)' : ''}
                    </label>
                  ))}
                </div>
              </div>

              {newUser.role === 'admin' && (
                <>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.75rem', marginBottom: 0 }}>
                    Leave unticked for access to ALL stores, or tick specific stores to restrict this Admin.
                  </p>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.75rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={newUser.can_edit}
                      onChange={e => setNewUser({ ...newUser, can_edit: e.target.checked })}
                    />
                    Allowed to edit store entries
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={newUser.can_manage_staff}
                      onChange={e => setNewUser({ ...newUser, can_manage_staff: e.target.checked })}
                    />
                    Allowed to create staff &amp; assign stores
                  </label>
                </>
              )}
              {newUser.role === 'store' && (
                <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.75rem' }}>
                  A store login must have exactly one store ticked.
                </p>
              )}

              <button type="submit" className={styles.primaryButton} style={{ marginTop: '1.25rem' }}>
                Create Login
              </button>
            </form>
          )}

          {/* User Profiles Table */}
          {loading ? (
            <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading user accounts...</div>
          ) : (
            <div className={styles.tableContainer}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Full Name</th>
                    <th>Email Address</th>
                    <th>System Role</th>
                    <th>Store Access</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map(user => {
                    const isEditing = editingUserId === user.id;

                    return (
                      <tr key={user.id}>
                        <td>
                          {isEditing ? (
                            <input
                              type="text"
                              value={editUserForm.full_name}
                              onChange={e => setEditUserForm({ ...editUserForm, full_name: e.target.value })}
                              style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                            />
                          ) : (
                            user.full_name || 'N/A'
                          )}
                        </td>
                        <td>{user.email}</td>
                        <td>
                          {isEditing ? (
                            <select
                              value={editUserForm.role}
                              onChange={e => setEditUserForm({ ...editUserForm, role: e.target.value })}
                              style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                            >
                              <option value="store">Store</option>
                              <option value="admin">Admin</option>
                              <option value="super_admin">Super Admin</option>
                            </select>
                          ) : null}
                          {isEditing && editUserForm.role === 'admin' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.4rem' }}>
                              <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={editUserForm.can_edit}
                                  onChange={e => setEditUserForm({ ...editUserForm, can_edit: e.target.checked })}
                                />
                                Allowed to edit
                              </label>
                              <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={editUserForm.can_manage_staff}
                                  onChange={e => setEditUserForm({ ...editUserForm, can_manage_staff: e.target.checked })}
                                />
                                Can manage staff
                              </label>
                            </div>
                          )}
                          {!isEditing && (
                            <span className={`${styles.badge} ${user.role === 'super_admin' ? styles.roleSuperAdmin : user.role === 'admin' ? styles.roleAdmin : styles.roleStore}`}>
                              {user.role === 'super_admin'
                                ? 'Super Admin'
                                : user.role === 'admin'
                                  ? (() => {
                                      const canEditEntries = Boolean(user.can_edit);
                                      const canStaff = typeof user.can_manage_staff === 'boolean' ? user.can_manage_staff : canEditEntries;
                                      if (canEditEntries && canStaff) return 'Admin (can edit · manage staff)';
                                      if (canEditEntries) return 'Admin (can edit)';
                                      if (canStaff) return 'Admin (manage staff)';
                                      return 'Admin (view only)';
                                    })()
                                  : 'Store'}
                            </span>
                          )}
                          {!user.is_active && <div style={{ color: 'var(--danger)', fontSize: '0.8rem', marginTop: '0.25rem' }}>Login turned off</div>}
                        </td>
                        <td>
                          {isEditing ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                              {stores.map(store => (
                                <label key={store.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem' }}>
                                  <input
                                    type="checkbox"
                                    checked={editUserForm.store_access.includes(store.id)}
                                    onChange={() => handleUserStoreAccessToggle(store.id)}
                                  />
                                  {store.name}{!store.is_active ? ' (Paused)' : ''}
                                </label>
                              ))}
                              {editUserForm.role === 'admin' && (
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                                  Leave unticked for access to ALL stores, or tick specific stores to restrict this Admin.
                                </span>
                              )}
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                              {user.store_access && user.store_access.length > 0 ? (
                                user.store_access.map(sId => {
                                  const st = stores.find(s => s.id === sId);
                                  return <span key={sId} className={styles.storeBadge}>{st ? `${st.name}${!st.is_active ? ' (Paused)' : ''}` : sId}</span>;
                                })
                              ) : (
                                <span className={styles.storeBadge}>{user.role === 'store' ? '⚠ No store linked' : 'All stores'}</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {isEditing ? (
                            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                              <button className={styles.btn} onClick={() => handleSaveUserEdit(user.id)}>
                                Save
                              </button>
                              <button className={styles.btnSecondary} onClick={() => setEditingUserId(null)}>
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                              <button
                                className={styles.btnSecondary}
                                onClick={() => {
                                  setEditingUserId(user.id);
                                  setEditUserForm({
                                    full_name: user.full_name || '',
                                    role: user.role || 'store',
                                    store_access: user.store_access || [],
                                    can_edit: Boolean(user.can_edit),
                                    can_manage_staff: typeof user.can_manage_staff === 'boolean' ? user.can_manage_staff : Boolean(user.can_edit),
                                  });
                                }}
                              >
                                Edit
                              </button>
                              <button className={styles.btnSecondary} onClick={() => handleSetPassword(user)}>
                                🔑 Set password
                              </button>
                              <button
                                className={styles.btnSecondary}
                                style={{
                                  color: '#dc2626',
                                  borderColor: '#fecaca',
                                  ...(user.id === myId ? { opacity: 0.45, cursor: 'not-allowed' } : {}),
                                }}
                                disabled={user.id === myId}
                                title={user.id === myId ? "You can't delete your own login" : 'Delete user login'}
                                onClick={() => handleDeleteUser(user)}
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* --- TAB 3: STORES --- */}
      {isSuperAdmin && activeTab === 'stores' && (
        <>
          {isAddingStore && (
            <form className={styles.card} onSubmit={handleCreateStore} style={{ marginBottom: '1.5rem' }}>
              <h3 style={{ margin: '0 0 1rem 0' }}>Add New Store</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Brand *</label>
                  <select
                    required
                    value={newStore.brand_id}
                    onChange={e => setNewStore({ ...newStore, brand_id: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  >
                    {brands.map(b => (
                      <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Store Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. BR Kandivali East"
                    value={newStore.name}
                    onChange={e => setNewStore({ ...newStore, name: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Store Code *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. BR-KND"
                    value={newStore.code}
                    onChange={e => setNewStore({ ...newStore, code: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Location</label>
                  <input
                    type="text"
                    placeholder="e.g. Mumbai"
                    value={newStore.location}
                    onChange={e => setNewStore({ ...newStore, location: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.3rem' }}>Rista Branch Name</label>
                  <input
                    type="text"
                    placeholder="Exact branch string in Rista CSV"
                    value={newStore.rista_branch_name}
                    onChange={e => setNewStore({ ...newStore, rista_branch_name: e.target.value })}
                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
                  />
                </div>
              </div>

              <button type="submit" className={styles.primaryButton} style={{ marginTop: '1.25rem' }}>
                Save Store
              </button>
            </form>
          )}

          {/* Filter Bar */}
          <div className={styles.filterBar} style={{ marginBottom: '1.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
            <input
              type="text"
              placeholder="Search stores by name, code, location, or Rista branch..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className={styles.searchInput}
              style={{ flex: 1 }}
            />
          </div>

          {loading ? (
            <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading stores...</div>
          ) : (
            <div className={styles.tableContainer}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Brand</th>
                    <th>Store Name</th>
                    <th>Code</th>
                    <th>Location</th>
                    <th>Rista Branch Name</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredStores.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
                        No stores found.
                      </td>
                    </tr>
                  ) : (
                    filteredStores.map(store => {
                      const isEditing = editingStoreId === store.id;
                      return (
                        <tr key={store.id}>
                          <td>
                            {isEditing ? (
                              <select
                                value={editStoreForm.brand_id}
                                onChange={e => setEditStoreForm({ ...editStoreForm, brand_id: e.target.value })}
                                style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                              >
                                {brands.map(b => (
                                  <option key={b.id} value={b.id}>{b.name}</option>
                                ))}
                              </select>
                            ) : (
                              <span className={styles.storeBadge}>{store.brands?.name || '—'}</span>
                            )}
                          </td>
                          <td style={{ fontWeight: 600 }}>
                            {isEditing ? (
                              <input
                                type="text"
                                value={editStoreForm.name}
                                onChange={e => setEditStoreForm({ ...editStoreForm, name: e.target.value })}
                                style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                              />
                            ) : (
                              store.name
                            )}
                          </td>
                          <td>
                            {isEditing ? (
                              <input
                                type="text"
                                value={editStoreForm.code}
                                onChange={e => setEditStoreForm({ ...editStoreForm, code: e.target.value })}
                                style={{ width: '90px', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                              />
                            ) : (
                              store.code
                            )}
                          </td>
                          <td>
                            {isEditing ? (
                              <input
                                type="text"
                                value={editStoreForm.location}
                                onChange={e => setEditStoreForm({ ...editStoreForm, location: e.target.value })}
                                style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                              />
                            ) : (
                              store.location || '—'
                            )}
                          </td>
                          <td>
                            {isEditing ? (
                              <input
                                type="text"
                                value={editStoreForm.rista_branch_name}
                                onChange={e => setEditStoreForm({ ...editStoreForm, rista_branch_name: e.target.value })}
                                placeholder="Exact branch name in Rista CSV"
                                style={{ padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
                              />
                            ) : (
                              store.rista_branch_name || <span style={{ color: 'var(--text-secondary)' }}>—</span>
                            )}
                          </td>
                          <td>
                            <span className={store.is_active ? styles.roleSuperAdmin : styles.roleStore}>
                              {store.is_active ? '✓ Active' : 'Paused'}
                            </span>
                          </td>
                          <td>
                            {isEditing ? (
                              <div style={{ display: 'flex', gap: '0.5rem' }}>
                                <button className={styles.btn} onClick={() => handleSaveStoreEdit(store.id)}>
                                  Save
                                </button>
                                <button className={styles.btnSecondary} onClick={() => setEditingStoreId(null)}>
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', gap: '0.5rem' }}>
                                <button
                                  className={styles.btnSecondary}
                                  onClick={() => {
                                    setEditingStoreId(store.id);
                                    setEditStoreForm({
                                      brand_id: store.brand_id,
                                      name: store.name,
                                      code: store.code,
                                      location: store.location || '',
                                      rista_branch_name: store.rista_branch_name || '',
                                      is_active: store.is_active,
                                    });
                                  }}
                                >
                                  Edit
                                </button>
                                <button className={styles.btnSecondary} onClick={() => handleToggleStoreActive(store)}>
                                  {store.is_active ? 'Pause' : 'Activate'}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

