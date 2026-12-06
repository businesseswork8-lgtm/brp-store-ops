'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useActiveStore } from '@/lib/hooks/useActiveStore';
import { isBRStore } from '@/lib/br';
import { istDate } from '@/lib/dates';
import { displayUnit, fromDisplay, toDisplay } from '@/lib/stock/units';
import styles from '../store.module.css';

type StaffMember = { id: string; name: string };

type ItemOption = {
  id: string;
  name: string;
  uom: string;
  rista_unit: string | null;
};

type ReplacementRow = {
  id: string;
  item_id: string;
  quantity_wasted: number;
  reason_notes: string | null;
  entry_date: string;
  items?: { name: string; uom: string; rista_unit: string | null } | null;
  staff_members?: { name: string } | null;
};

export default function StoreReplacementsPage() {
  const { supabase, store } = useActiveStore();
  const [date, setDate] = useState(istDate());
  const [items, setItems] = useState<ItemOption[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [logs, setLogs] = useState<ReplacementRow[]>([]);
  const [loading, setLoading] = useState(false);

  const [returnedItem, setReturnedItem] = useState('');
  const [givenItemId, setGivenItemId] = useState('');
  const [givenQty, setGivenQty] = useState('');
  const [staffMemberId, setStaffMemberId] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const isBR = store ? isBRStore(store) : false;

  const loadData = useCallback(async () => {
    if (!store) return;
    setLoading(true);
    try {
      const [{ data: itemData }, { data: staffData }, { data: logData }] = await Promise.all([
        supabase
          .from('items')
          .select('id, name, uom, rista_unit, item_categories!inner(brand_id, is_flavour)')
          .eq('is_active', true)
          .eq('item_categories.brand_id', store.brand_id)
          .order('name'),
        supabase
          .from('staff_members')
          .select('id, name')
          .eq('store_id', store.id)
          .eq('is_active', true)
          .order('name'),
        supabase
          .from('daily_wastage_log')
          .select('id, item_id, quantity_wasted, reason_notes, entry_date, items(name, uom, rista_unit), staff_members(name)')
          .eq('store_id', store.id)
          .eq('entry_date', date)
          .ilike('reason_notes', '[REPLACEMENT]%')
          .order('created_at', { ascending: false }),
      ]);

      const br = isBRStore(store);
      const list: ItemOption[] = (itemData || [])
        .filter(i => !br || (i as unknown as { item_categories: { is_flavour: boolean } }).item_categories?.is_flavour)
        .map((i: Record<string, unknown>) => ({
          id: String(i.id),
          name: String(i.name),
          uom: String(i.uom || 'nos'),
          rista_unit: i.rista_unit ? String(i.rista_unit) : null,
        }));

      setItems(list);
      setStaffList((staffData || []) as StaffMember[]);
      if (list.length > 0 && !list.some(i => i.id === givenItemId)) {
        setGivenItemId(list[0].id);
      }
      if (staffData && staffData.length > 0 && !staffData.some(s => s.id === staffMemberId)) {
        setStaffMemberId(staffData[0].id);
      }
      setLogs((logData || []) as unknown as ReplacementRow[]);
    } finally {
      setLoading(false);
    }
  }, [supabase, store, date, givenItemId, staffMemberId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectedItem = items.find(i => i.id === givenItemId) || null;
  const unitLabel = selectedItem ? (isBR ? 'grams' : displayUnit(selectedItem.rista_unit, selectedItem.uom)) : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!store || !selectedItem || !returnedItem.trim() || !givenQty || Number(givenQty) <= 0) {
      setMessage({ type: 'error', text: 'Please fill in the returned item, given item, and quantity.' });
      return;
    }

    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const rawQty = Number(givenQty);
      const storedQty = isBR ? rawQty : fromDisplay(rawQty, selectedItem.rista_unit, selectedItem.uom);
      const reasonNotes = `[REPLACEMENT] Returned: ${returnedItem.trim()}${notes.trim() ? ` | ${notes.trim()}` : ''}`;

      const { error } = await supabase.from('daily_wastage_log').insert({
        store_id: store.id,
        item_id: selectedItem.id,
        entry_date: date,
        quantity_wasted: storedQty,
        reason: 'other',
        reason_notes: reasonNotes,
        staff_member_id: staffMemberId || null,
        submitted_by_profile_id: user?.id || null,
      });

      if (error) throw error;

      setReturnedItem('');
      setGivenQty('');
      setNotes('');
      setMessage({ type: 'success', text: 'Replacement logged and deducted from stock variance.' });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: 'Could not save replacement: ' + (err instanceof Error ? err.message : String(err)),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Remove this replacement entry?')) return;
    await supabase.from('daily_wastage_log').delete().eq('id', id);
    await loadData();
  };

  if (!store) {
    return <div className={styles.container}>No store is assigned to this login.</div>;
  }

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>🔄 Replacements</h1>
          <p className={styles.subtitle}>
            Log customer item exchanges for <strong>{store.name}</strong> ({isBR ? 'Baskin Robbins flavours' : '99 Pancakes items'})
          </p>
        </div>
        <input
          type="date"
          value={date}
          onChange={e => setDate(e.target.value)}
          className={styles.input}
          style={{ width: 'auto' }}
        />
      </header>

      {message && (
        <div
          style={{
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            marginBottom: '1rem',
            background: message.type === 'error' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(34, 197, 94, 0.12)',
            color: message.type === 'error' ? '#ef4444' : '#22c55e',
            border: `1px solid ${message.type === 'error' ? 'rgba(239, 68, 68, 0.3)' : 'rgba(34, 197, 94, 0.3)'}`,
          }}
        >
          {message.text}
        </div>
      )}

      <form onSubmit={handleSubmit} className={styles.card} style={{ marginBottom: '1.5rem' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
          <div>
            <label className={styles.label}>Returned Item / Order</label>
            <input
              type="text"
              className={styles.input}
              placeholder={isBR ? 'e.g. Cotton Candy Regular Scoop' : 'e.g. KitKat Waffle'}
              value={returnedItem}
              onChange={e => setReturnedItem(e.target.value)}
              required
            />
          </div>

          <div>
            <label className={styles.label}>
              {isBR ? 'Replacement Flavour Given' : 'Replacement Item Given'}
            </label>
            <select
              className={styles.input}
              value={givenItemId}
              onChange={e => setGivenItemId(e.target.value)}
              required
            >
              {items.map(it => (
                <option key={it.id} value={it.id}>
                  {it.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={styles.label}>Quantity Given ({unitLabel || 'qty'})</label>
            <input
              type="number"
              step="any"
              min="0.01"
              className={styles.input}
              placeholder={isBR ? 'e.g. 95 (grams)' : 'e.g. 1'}
              value={givenQty}
              onChange={e => setGivenQty(e.target.value)}
              required
            />
          </div>

          {staffList.length > 0 && (
            <div>
              <label className={styles.label}>Staff Member</label>
              <select
                className={styles.input}
                value={staffMemberId}
                onChange={e => setStaffMemberId(e.target.value)}
              >
                {staffList.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div style={{ gridColumn: '1 / -1' }}>
            <label className={styles.label}>Notes (optional)</label>
            <input
              type="text"
              className={styles.input}
              placeholder="e.g. Customer didn't like flavour / melted on delivery"
              value={notes}
              onChange={e => setNotes(e.target.value)}
            />
          </div>
        </div>

        <div style={{ marginTop: '1rem' }}>
          <button type="submit" disabled={saving} className={styles.primaryBtn}>
            {saving ? 'Saving…' : 'Log Replacement'}
          </button>
        </div>
      </form>

      <div className={styles.card}>
        <h2 style={{ fontSize: '1.05rem', marginBottom: '0.75rem' }}>
          Replacements on {date} ({logs.length})
        </h2>
        {loading ? (
          <p style={{ color: 'var(--text-secondary)' }}>Loading…</p>
        ) : logs.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)' }}>No replacements logged for this date.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {logs.map(row => {
              const qtyText = row.items
                ? isBR
                  ? `${row.quantity_wasted} g`
                  : `${toDisplay(row.quantity_wasted, row.items.rista_unit, row.items.uom)} ${displayUnit(row.items.rista_unit, row.items.uom)}`
                : String(row.quantity_wasted);
              return (
                <div
                  key={row.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '0.75rem',
                    borderRadius: '8px',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border-color)',
                    gap: '1rem',
                  }}
                >
                  <div>
                    <strong>{row.items?.name || 'Item'}</strong> — {qtyText}
                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                      {(row.reason_notes || '').replace(/^\[REPLACEMENT\]\s*/, '')}
                      {row.staff_members?.name ? ` · By ${row.staff_members.name}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(row.id)}
                    style={{
                      background: 'transparent',
                      border: '1px solid rgba(239, 68, 68, 0.4)',
                      color: '#ef4444',
                      borderRadius: '6px',
                      padding: '0.3rem 0.6rem',
                      cursor: 'pointer',
                      fontSize: '0.8rem',
                    }}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
