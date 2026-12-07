'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import styles from '@/app/(dashboard)/store/store.module.css';
import { istDate, shortDate } from '@/lib/dates';
import {
  NonBulkMovement,
  NonBulkStockItem,
  STOCK_CATEGORY_META,
} from '@/lib/stock/br-nonbulk';

type StaffMember = { id: string; name: string };

const NONBULK_MOVES = [
  { v: 'received', label: 'Received from TJUK / Warehouse' },
  { v: 'transfer_in', label: 'Transfer IN (from another store)' },
  { v: 'transfer_out', label: 'Transfer OUT (to another store)' },
  { v: 'wastage', label: 'Damaged / Wasted' },
] as const;

type MovementType = typeof NONBULK_MOVES[number]['v'];

const NONBULK_CATS = ['All', 'Prepack', 'Cakes', 'Sticks & Bars', 'Bakery & Waffles', 'Syrups & Spreads'] as const;

export function BRNonBulkInward({
  supabase,
  storeId,
  staffList,
  canManageAllDates,
}: {
  supabase: SupabaseClient;
  storeId: string;
  staffList: StaffMember[];
  canManageAllDates: boolean;
}) {
  const today = istDate();
  const [expanded, setExpanded] = useState(false);
  const [items, setItems] = useState<NonBulkStockItem[]>([]);
  const [movements, setMovements] = useState<NonBulkMovement[]>([]);
  const [loading, setLoading] = useState(true);

  const [entryDate, setEntryDate] = useState(today);
  const [move, setMove] = useState<MovementType>('received');
  const [staffId, setStaffId] = useState('');
  const [poRef, setPoRef] = useState('');
  const [catFilter, setCatFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const loadData = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    const [{ data: stockRows }, { data: movRows }] = await Promise.all([
      supabase
        .from('br_nonbulk_stock')
        .select('*')
        .eq('store_id', storeId)
        .order('sort_order', { ascending: true })
        .order('item_name', { ascending: true }),
      supabase
        .from('br_nonbulk_movements')
        .select('id, store_id, nonbulk_item_id, entry_date, movement, quantity, po_reference, staff_member_id, created_at, staff_members(name)')
        .eq('store_id', storeId)
        .order('entry_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(100),
    ]);
    setItems(((stockRows || []) as unknown as NonBulkStockItem[]).map(r => ({
      ...r,
      pack_size: Number(r.pack_size) || 1,
      quantity: Number(r.quantity) || 0,
      tjuk_price: Number(r.tjuk_price) || 0,
    })));
    setMovements((movRows || []) as unknown as NonBulkMovement[]);
    setLoading(false);
  }, [supabase, storeId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const itemById = useMemo(() => {
    const m: Record<string, NonBulkStockItem> = {};
    items.forEach(i => { m[i.id] = i; });
    return m;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(i => {
      if (catFilter !== 'All' && i.category_group !== catFilter) return false;
      if (!q) return true;
      return (
        i.item_name.toLowerCase().includes(q) ||
        i.flavour.toLowerCase().includes(q) ||
        i.sub_category.toLowerCase().includes(q)
      );
    });
  }, [items, catFilter, search]);

  const enteredCount = useMemo(
    () => Object.values(qtyMap).filter(v => Number(v) > 0).length,
    [qtyMap]
  );

  const handleSave = async () => {
    setMsg(null);
    const rowsToInsert = Object.entries(qtyMap)
      .map(([itemId, raw]) => ({ itemId, qty: Number(raw) }))
      .filter(x => !isNaN(x.qty) && x.qty > 0);

    if (rowsToInsert.length === 0) {
      setMsg({ text: 'Enter quantity for at least one item.', type: 'error' });
      return;
    }
    if (!staffId) {
      setMsg({ text: 'Please select who received / logged this stock.', type: 'error' });
      return;
    }

    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const payload = rowsToInsert.map(r => ({
        store_id: storeId,
        nonbulk_item_id: r.itemId,
        entry_date: entryDate,
        movement: move,
        quantity: r.qty,
        po_reference: poRef.trim() || null,
        staff_member_id: staffId,
        submitted_by_profile_id: user?.id ?? null,
      }));
      const { error } = await supabase.from('br_nonbulk_movements').insert(payload);
      if (error) throw error;
      setQtyMap({});
      setPoRef('');
      setMsg({
        text: `Saved ${rowsToInsert.length} non-bulk stock ${move === 'received' ? 'inward' : move.replace('_', ' ')} entr${rowsToInsert.length === 1 ? 'y' : 'ies'}! Live Freezer Inventory is updated.`,
        type: 'success',
      });
      await loadData();
    } catch (err) {
      console.error(err);
      setMsg({ text: err instanceof Error ? err.message : 'Could not save non-bulk inward.', type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMovement = async (mvId: string) => {
    if (!confirm('Delete this non-bulk inward entry?')) return;
    const { error } = await supabase.from('br_nonbulk_movements').delete().eq('id', mvId);
    if (error) {
      setMsg({ text: 'Could not delete entry: ' + error.message, type: 'error' });
      return;
    }
    await loadData();
  };

  if (loading || items.length === 0) return null;

  return (
    <div style={{ marginTop: '1.75rem', border: '1px solid var(--border-color)', borderRadius: '12px', padding: '1.15rem', background: 'var(--bg-secondary)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>
            📦 Non-Bulk Stock Inward (Prepack, Cakes, Sticks, Bakery &amp; Syrups)
          </h3>
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Log TJUK inward for 700ml/450ml tubs, 500gm cakes, sticks, brownies, waffles &amp; spreads — automatically adds to Live Freezer Inventory.
          </p>
        </div>
        <button
          type="button"
          className={styles.button}
          style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.86rem' }}
          onClick={() => setExpanded(e => !e)}
        >
          {expanded ? 'Hide Non-Bulk Form' : '+ Log Non-Bulk Inward'}
        </button>
      </div>

      {msg && (
        <div
          style={{
            marginTop: '0.85rem',
            padding: '0.65rem 0.9rem',
            borderRadius: '8px',
            fontSize: '0.84rem',
            fontWeight: 600,
            background: msg.type === 'success' ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
            border: `1px solid ${msg.type === 'success' ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
            color: msg.type === 'success' ? '#6ee7b7' : '#fca5a5',
          }}
        >
          {msg.text}
        </div>
      )}

      {expanded && (
        <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <input
              type="date"
              className={styles.input}
              style={{ width: 'auto' }}
              value={entryDate}
              max={today}
              disabled={!canManageAllDates}
              onChange={e => setEntryDate(e.target.value)}
            />
            <select
              className={styles.select}
              style={{ width: 'auto' }}
              value={move}
              onChange={e => setMove(e.target.value as MovementType)}
            >
              {NONBULK_MOVES.map(m => (
                <option key={m.v} value={m.v}>{m.label}</option>
              ))}
            </select>
            <select
              className={styles.select}
              style={{ width: 'auto' }}
              value={staffId}
              onChange={e => setStaffId(e.target.value)}
            >
              <option value="">Who received it? *</option>
              {staffList.map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <input
              type="text"
              className={styles.input}
              style={{ flex: 1, minWidth: 160 }}
              placeholder="TJUK Invoice / Challan # (optional)"
              value={poRef}
              onChange={e => setPoRef(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {NONBULK_CATS.map(c => (
              <button
                key={c}
                type="button"
                onClick={() => setCatFilter(c)}
                style={{
                  padding: '0.3rem 0.65rem',
                  borderRadius: '999px',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: catFilter === c ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                  background: catFilter === c ? 'rgba(99,102,241,0.18)' : 'transparent',
                  color: 'inherit',
                }}
              >
                {c !== 'All' && STOCK_CATEGORY_META[c] ? `${STOCK_CATEGORY_META[c].icon} ` : ''}{c}
              </button>
            ))}
            <input
              type="text"
              className={styles.input}
              style={{ flex: 1, minWidth: 180 }}
              placeholder="Search item or flavour…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>

          <div className={styles.formContainer} style={{ maxHeight: 380, overflowY: 'auto' }}>
            <div className={styles.itemGrid}>
              {filteredItems.map(item => {
                const v = qtyMap[item.id] ?? '';
                const unitHint = item.pack_size > 1 ? `${item.unit} (1 pack = ${item.pack_size}${item.unit})` : item.unit;
                return (
                  <div key={item.id} className={styles.itemRow}>
                    <div className={styles.itemInfo}>
                      <span className={styles.itemName}>
                        {item.item_name}
                        {item.flavour && item.flavour.toLowerCase() !== item.item_name.toLowerCase() ? ` — ${item.flavour}` : ''}
                      </span>
                      <span className={styles.badge}>{item.sub_category} · {unitHint}</span>
                    </div>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      className={styles.input}
                      style={{ width: 95, textAlign: 'right' }}
                      placeholder={`0 ${item.unit}`}
                      value={v}
                      onChange={e => setQtyMap(prev => ({ ...prev, [item.id]: e.target.value }))}
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              {enteredCount} item{enteredCount === 1 ? '' : 's'} entered
            </span>
            <button
              type="button"
              className={styles.button}
              style={{ width: 'auto', padding: '0.55rem 1.25rem' }}
              disabled={saving || enteredCount === 0}
              onClick={handleSave}
            >
              {saving ? 'Saving…' : `Save Non-Bulk ${move === 'received' ? 'Inward' : 'Entry'} (${enteredCount})`}
            </button>
          </div>
        </div>
      )}

      {/* Recent non-bulk movements */}
      {movements.length > 0 && (
        <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid var(--border-color)' }}>
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
            Recent Non-Bulk Stock Entries ({movements.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: 220, overflowY: 'auto' }}>
            {movements.slice(0, 20).map(mv => {
              const item = itemById[mv.nonbulk_item_id];
              const isOut = mv.movement === 'transfer_out' || mv.movement === 'wastage';
              const canDel = canManageAllDates || mv.entry_date === today;
              return (
                <div
                  key={mv.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.6rem',
                    fontSize: '0.82rem',
                    padding: '0.45rem 0.65rem',
                    borderRadius: '8px',
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid var(--border-color)',
                  }}
                >
                  <div>
                    <strong>{item ? item.item_name : 'Item'}</strong>
                    {item?.flavour && item.flavour.toLowerCase() !== item.item_name.toLowerCase() ? ` (${item.flavour})` : ''}{' '}
                    <span style={{ color: isOut ? '#f87171' : '#34d399', fontWeight: 700 }}>
                      {isOut ? '−' : '+'}{Number(mv.quantity).toLocaleString('en-IN')} {item?.unit || ''}
                    </span>
                    <span style={{ color: 'var(--text-secondary)', marginLeft: '0.45rem', fontSize: '0.75rem' }}>
                      · {shortDate(mv.entry_date)} · {mv.movement.replace('_', ' ')}
                      {mv.staff_members?.name ? ` · ${mv.staff_members.name}` : ''}
                      {mv.po_reference ? ` · #${mv.po_reference}` : ''}
                    </span>
                  </div>
                  {canDel && (
                    <button
                      type="button"
                      onClick={() => handleDeleteMovement(mv.id)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#f87171',
                        cursor: 'pointer',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                      }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
