'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { StockTabs } from '@/components/store/StockTabs';
import {
  NonBulkMovement,
  NonBulkStockItem,
  STOCK_CATEGORY_META,
  STOCK_CATEGORY_ORDER,
} from '@/lib/stock/br-nonbulk';
import { displayUnit, fromDisplay, toDisplay } from '@/lib/stock/units';
import styles from '../store.module.css';
import { canEditStore, useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, displayDate, shortDate, formatTime } from '@/lib/dates';
import { isBRStore, isRollCakeItem } from '@/lib/br';
import {
  BulkTub,
  EMPTY_BOX_GRAMS,
  FULL_BOX_GRAMS,
  MAX_SEALED_BOX_GROSS_GRAMS,
  parseScaleGrossGrams,
} from '@/lib/icecream';
import { fetchStoreStaff } from '@/lib/staff';

const MOVES = [
  { v: 'received', label: 'Received from warehouse' },
  { v: 'transfer_in', label: 'Transfer IN (from another store)' },
  { v: 'transfer_out', label: 'Transfer OUT (to another store)' },
] as const;
type Move = typeof MOVES[number]['v'];

type Item = {
  id: string;
  name: string;
  uom: string;
  tare_grams: number;
  full_box_grams: number | null;
  category_name?: string | null;
  rista_unit: string | null;
};

function getFullBoxGrams(item: { name?: string | null; full_box_grams?: number | null; category_name?: string | null }): number {
  if (item.full_box_grams && item.full_box_grams > 0) return item.full_box_grams;
  const name = (item.name || '').toLowerCase();
  const cat = (item.category_name || '').toLowerCase();
  if (name.includes('roll cake') || cat.includes('roll cake')) {
    return name.includes('iranian') ? 637 : 900;
  }
  return FULL_BOX_GRAMS;
}

type StaffMember = { id: string; name: string };

type Delivery = {
  id: string;
  store_id: string;
  item_id: string;
  entry_date: string;
  quantity: number;
  boxes: number | null;
  movement?: Move | string;
  created_at: string;
  po_reference: string | null;
  staff_member_id: string | null;
  items: { id?: string; name: string; uom: string; tare_grams?: number; full_box_grams?: number | null; rista_unit: string | null } | null;
  staff_members: { id?: string; name: string } | null;
};

type EditModalState = {
  id: string;
  isNonBulk?: boolean;
  itemId: string;
  itemName: string;
  isBox: boolean;
  isIceCreamBulk: boolean;
  fullBoxGrams: number;
  uom: string;
  ristaUnit: string | null;
  unit: string;
  entry_date: string;
  qty: string;
  tubWeights: Array<{ id?: string; gross: string; status?: string }>;
  movement: Move;
  staff_member_id: string;
  po_reference: string;
};

const BR_INWARD_CATS = ['All', ...STOCK_CATEGORY_ORDER] as const;

export default function DeliveriesPage() {
  const { supabase, store, profile, loading: storeLoading } = useActiveStore();
  const [items, setItems] = useState<Item[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [allDeliveries, setAllDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Super Admin or Admin with can_edit can edit/delete/backdate any date;
  // Store staff can edit/delete deliveries only for today's shift.
  const canEdit = canEditStore(profile, store?.id);
  const prevStoreIdRef = useRef<string | null>(null);

  const [today, setToday] = useState(() => istDate());
  const canModifyRow = useCallback((entryDate: string) => {
    if (canEdit) return true;
    return profile?.role === 'store' && entryDate === today;
  }, [canEdit, profile?.role, today]);

  // Active view:
  // 'today' = Quick entry for Today's shift
  // 'dates' = List of all dates on which stock was received
  // 'date_detail' = Details of deliveries for a specific chosen date
  const [viewMode, setViewMode] = useState<'today' | 'dates' | 'date_detail'>('dates');
  const [selectedDate, setSelectedDate] = useState<string>(today);

  // Entry form state (when logging new stock for selectedDate)
  const [showAddForm, setShowAddForm] = useState(false);
  const [move, setMove] = useState<Move>('received');
  const [staff, setStaff] = useState('');
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  // Per-box scale (gross) weights for incoming ice cream/gelato bulks: itemId -> string[]
  const [boxWeights, setBoxWeights] = useState<Record<string, string[]>>({});
  // Selected sealed tub IDs for Transfer OUT: itemId -> string[]
  const [selectedOutTubIds, setSelectedOutTubIds] = useState<Record<string, string[]>>({});
  // All tracked bulk tubs for this BR store
  const [allTubs, setAllTubs] = useState<BulkTub[]>([]);
  // Non-bulk sellable products & movements for BR stores (Prepack, Cakes, Sticks & Bars, Bakery & Waffles, Syrups & Spreads)
  const [nonBulkItems, setNonBulkItems] = useState<NonBulkStockItem[]>([]);
  const [nonBulkMovements, setNonBulkMovements] = useState<NonBulkMovement[]>([]);
  const [nonBulkQty, setNonBulkQty] = useState<Record<string, string>>({});
  const [catFilter, setCatFilter] = useState<string>('All');

  // Search filter for dates list
  const [dateSearch, setDateSearch] = useState('');

  // Date picker for manually adding a delivery to a past date
  const [customNewDate, setCustomNewDate] = useState('');

  // Edit record state (Admin only)
  const [editItem, setEditItem] = useState<EditModalState | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Feedback toast
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const showToast = (message: string, type: 'success' | 'error') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const isBox = useCallback((i: { tare_grams?: number; boxes?: number | null }) => {
    if (i.boxes !== null && i.boxes !== undefined) return true;
    return Number(i.tare_grams || 0) > 0;
  }, []);

  const isIceCreamBulk = useCallback(
    (i: { name?: string | null; category_name?: string | null; tare_grams?: number; boxes?: number | null }) =>
      isBRStore(store) && isBox(i) && !isRollCakeItem(i.name, i.category_name),
    [store, isBox]
  );

  const sealedTubsByItem = useMemo(() => {
    const map: Record<string, BulkTub[]> = {};
    for (const t of allTubs) {
      if (t.status !== 'sealed') continue;
      if (!map[t.item_id]) map[t.item_id] = [];
      map[t.item_id].push(t);
    }
    return map;
  }, [allTubs]);

  const tubsByPO = useMemo(() => {
    const map: Record<string, BulkTub[]> = {};
    for (const t of allTubs) {
      if (!t.purchase_order_id) continue;
      if (!map[t.purchase_order_id]) map[t.purchase_order_id] = [];
      map[t.purchase_order_id].push(t);
    }
    return map;
  }, [allTubs]);

  const handleQtyChange = (item: Item, val: string) => {
    setQty(q => ({ ...q, [item.id]: val }));
    if (isIceCreamBulk(item) && move !== 'transfer_out') {
      const n = Math.max(0, Math.min(30, parseInt(val, 10) || 0));
      setBoxWeights(prev => {
        const cur = prev[item.id] || [];
        if (n === 0) {
          const next = { ...prev };
          delete next[item.id];
          return next;
        }
        const resized = Array.from({ length: n }, (_, idx) => cur[idx] ?? '');
        return { ...prev, [item.id]: resized };
      });
    }
  };

  const handleBoxWeightChange = (itemId: string, idx: number, val: string) => {
    const cleaned = val.replace(/[^0-9.]/g, '');
    setBoxWeights(prev => {
      const arr = [...(prev[itemId] || [])];
      arr[idx] = cleaned;
      return { ...prev, [itemId]: arr };
    });
  };

  const toggleOutTub = (itemId: string, tubId: string) => {
    setSelectedOutTubIds(prev => {
      const cur = prev[itemId] || [];
      const nextIds = cur.includes(tubId) ? cur.filter(x => x !== tubId) : [...cur, tubId];
      setQty(q => ({ ...q, [itemId]: nextIds.length > 0 ? String(nextIds.length) : '' }));
      return { ...prev, [itemId]: nextIds };
    });
  };

  // Fetch all deliveries, bulk tubs, and (for BR) non-bulk stock movements
  const fetchDeliveries = useCallback(async (storeId: string, brStore = false) => {
    const [{ data, error }, { data: tubRows }, nbMovRes] = await Promise.all([
      supabase
        .from('purchase_orders')
        .select('id, store_id, item_id, entry_date, quantity, boxes, movement, created_at, po_reference, staff_member_id, items(id, name, uom, tare_grams, full_box_grams, rista_unit), staff_members(id, name)')
        .eq('store_id', storeId)
        .order('entry_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(3000),
      supabase
        .from('br_bulk_tubs')
        .select('*')
        .eq('store_id', storeId)
        .order('received_date', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(5000),
      brStore
        ? supabase
            .from('br_nonbulk_movements')
            .select('id, store_id, nonbulk_item_id, entry_date, movement, quantity, po_reference, staff_member_id, created_at, staff_members(name)')
            .eq('store_id', storeId)
            .order('entry_date', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(3000)
        : Promise.resolve({ data: [] }),
    ]);

    if (error) {
      console.error('Error fetching deliveries:', error);
      showToast('Could not load deliveries: ' + error.message, 'error');
    }
    setAllDeliveries((data || []) as unknown as Delivery[]);
    setAllTubs((tubRows || []) as unknown as BulkTub[]);
    setNonBulkMovements((nbMovRes.data || []) as unknown as NonBulkMovement[]);
  }, [supabase]);

  // Initial load
  const load = useCallback(async () => {
    if (!store) return;
    setLoading(true);
    if (prevStoreIdRef.current !== store.id) {
      prevStoreIdRef.current = store.id;
      const d = istDate();
      setToday(d);
      setSelectedDate(d);
      setViewMode('dates');
      setShowAddForm(false);
      setStaff('');
      setNote('');
      setQty({});
      setNonBulkQty({});
      setCatFilter('All');
      setBoxWeights({});
      setSelectedOutTubIds({});
      setEditItem(null);
      setCustomNewDate('');
    }
    const br = isBRStore(store);
    const [st, { data: itemRows }, nbStockRes] = await Promise.all([
      fetchStoreStaff(supabase, store.id),
      supabase.from('items')
        .select('id, name, uom, tare_grams, full_box_grams, rista_unit, item_categories!inner(brand_id, is_flavour, name)')
        .eq('is_active', true)
        .eq('item_categories.brand_id', store.brand_id)
        .order('name'),
      br
        ? supabase
            .from('br_nonbulk_stock')
            .select('*')
            .eq('store_id', store.id)
            .order('sort_order', { ascending: true })
            .order('item_name', { ascending: true })
        : Promise.resolve({ data: [] }),
    ]);

    const rows = (itemRows || []).filter(i => {
      if (!br) return true;
      const cat = (i as unknown as { item_categories: { is_flavour: boolean; name?: string } }).item_categories;
      return Boolean(cat?.is_flavour || /roll cake/i.test(cat?.name || '') || /roll cake/i.test(i.name || ''));
    });
    setStaffList(st || []);
    setItems(rows.map(i => {
      const cat = (i as unknown as { item_categories: { name?: string } }).item_categories;
      return {
        id: i.id,
        name: i.name,
        uom: i.uom,
        tare_grams: Number(i.tare_grams) || 0,
        full_box_grams: i.full_box_grams === null || i.full_box_grams === undefined ? null : Number(i.full_box_grams),
        category_name: cat?.name || null,
        rista_unit: i.rista_unit,
      };
    }));
    setNonBulkItems(
      ((nbStockRes.data || []) as unknown as NonBulkStockItem[]).map(r => ({
        ...r,
        pack_size: Number(r.pack_size) || 1,
        quantity: Number(r.quantity) || 0,
        tjuk_price: Number(r.tjuk_price) || 0,
      }))
    );

    await fetchDeliveries(store.id, br);
    setLoading(false);
  }, [supabase, store, fetchDeliveries]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store?.id]);

  const nonBulkById = useMemo(() => {
    const m: Record<string, NonBulkStockItem> = {};
    nonBulkItems.forEach(i => { m[i.id] = i; });
    return m;
  }, [nonBulkItems]);

  // Group deliveries (both bulk purchase_orders and BR non-bulk movements) by entry_date
  const dateGroups = useMemo(() => {
    const poMap = new Map<string, Delivery[]>();
    const nbMap = new Map<string, NonBulkMovement[]>();
    const allDates = new Set<string>();
    for (const d of allDeliveries) {
      allDates.add(d.entry_date);
      const arr = poMap.get(d.entry_date) || [];
      arr.push(d);
      poMap.set(d.entry_date, arr);
    }
    for (const m of nonBulkMovements) {
      allDates.add(m.entry_date);
      const arr = nbMap.get(m.entry_date) || [];
      arr.push(m);
      nbMap.set(m.entry_date, arr);
    }
    const groups = Array.from(allDates).map(date => {
      const entries = poMap.get(date) || [];
      const nbEntries = nbMap.get(date) || [];
      const totalBoxes = entries.reduce((sum, i) => {
        const sign = i.movement === 'transfer_out' ? -1 : 1;
        return sum + sign * (i.boxes || 0);
      }, 0);
      const totalGrams = entries.reduce((sum, i) => {
        if (i.items?.uom !== 'grams') return sum;
        const sign = i.movement === 'transfer_out' ? -1 : 1;
        return sum + sign * Number(i.quantity || 0);
      }, 0);
      const receivers = Array.from(new Set([
        ...entries.map(i => i.staff_members?.name),
        ...nbEntries.map(i => i.staff_members?.name),
      ].filter(Boolean))) as string[];
      const notes = Array.from(new Set([
        ...entries.map(i => i.po_reference),
        ...nbEntries.map(i => i.po_reference),
      ].filter(Boolean))) as string[];
      return {
        date,
        entries,
        nbEntries,
        count: entries.length + nbEntries.length,
        nbCount: nbEntries.length,
        totalBoxes,
        totalKg: totalGrams / 1000,
        receivers,
        notes,
      };
    });
    // Sort newest date first
    groups.sort((a, b) => b.date.localeCompare(a.date));
    return groups;
  }, [allDeliveries, nonBulkMovements]);

  // Filtered dates based on search
  const filteredDateGroups = useMemo(() => {
    const s = dateSearch.trim().toLowerCase();
    if (!s) return dateGroups;
    return dateGroups.filter(g => {
      if (g.date.includes(s) || displayDate(g.date).toLowerCase().includes(s)) return true;
      if (g.receivers.some(r => r.toLowerCase().includes(s))) return true;
      if (g.notes.some(n => n.toLowerCase().includes(s))) return true;
      if (g.entries.some(e => (e.items?.name || '').toLowerCase().includes(s))) return true;
      if (g.nbEntries.some(e => {
        const nb = nonBulkById[e.nonbulk_item_id];
        return nb && `${nb.item_name} ${nb.flavour} ${nb.sub_category}`.toLowerCase().includes(s);
      })) return true;
      return false;
    });
  }, [dateGroups, dateSearch, nonBulkById]);

  // Deliveries for the currently selected date
  const selectedDateEntries = useMemo(() => {
    return allDeliveries.filter(d => d.entry_date === selectedDate);
  }, [allDeliveries, selectedDate]);

  const selectedDateNonBulk = useMemo(() => {
    return nonBulkMovements.filter(m => m.entry_date === selectedDate);
  }, [nonBulkMovements, selectedDate]);

  // Drill into a specific date
  const handleOpenDate = (date: string) => {
    setSelectedDate(date);
    setViewMode('date_detail');
    setShowAddForm(false);
    setQty({});
    setNonBulkQty({});
    setBoxWeights({});
    setSelectedOutTubIds({});
    setSearch('');
  };

  const filledIds = Object.keys(qty).filter(id => (qty[id] ?? '').trim() !== '');
  const filledNonBulkIds = Object.keys(nonBulkQty).filter(id => Number(nonBulkQty[id]) > 0);
  const totalFilledCount = filledIds.length + filledNonBulkIds.length;

  // Save new items (bulk + non-bulk) for selectedDate
  const saveAll = async () => {
    if (!store) return;
    if (!staff) { showToast('Please select who received it', 'error'); return; }
    if (!totalFilledCount) { showToast('Type a number next to at least one item', 'error'); return; }

    const entryDateToUse = selectedDate;

    type PreparedRow = {
      po: {
        store_id: string;
        item_id: string;
        entry_date: string;
        quantity: number;
        boxes: number | null;
        movement: Move;
        supplier_name: string | null;
        po_reference: string | null;
        staff_member_id: string;
      };
      newTubs?: Array<{ gross_grams: number; tare_grams: number; net_grams: number; fill_variance_grams: number }>;
      outTubIds?: string[];
    };

    const prepared: PreparedRow[] = [];
    for (const id of filledIds) {
      const item = items.find(i => i.id === id);
      if (!item) continue;
      const n = Number(qty[id]);
      if (isNaN(n) || n < 0) { showToast(`Check the number for ${item.name}`, 'error'); return; }
      if (n === 0) continue;
      if (isBox(item) && !Number.isInteger(n)) { showToast(`${item.name}: enter whole boxes`, 'error'); return; }

      if (isIceCreamBulk(item)) {
        const tare = Number(item.tare_grams) > 0 ? Number(item.tare_grams) : EMPTY_BOX_GRAMS;
        const std = getFullBoxGrams(item);

        if (move === 'transfer_out') {
          const pickedIds = selectedOutTubIds[item.id] || [];
          const avail = sealedTubsByItem[item.id] || [];
          const pickedTubs = avail.filter(t => pickedIds.includes(t.id));
          if (pickedTubs.length > n) {
            showToast(`${item.name}: selected ${pickedTubs.length} boxes but quantity is ${n}`, 'error');
            return;
          }
          const untrackedOut = Math.max(0, n - pickedTubs.length);
          const totalNet = pickedTubs.reduce((s, t) => s + Number(t.net_grams), 0) + untrackedOut * std;
          prepared.push({
            po: {
              store_id: store.id,
              item_id: item.id,
              entry_date: entryDateToUse,
              quantity: Math.round(totalNet),
              boxes: n,
              movement: move,
              supplier_name: null,
              po_reference: note.trim() || null,
              staff_member_id: staff,
            },
            outTubIds: pickedTubs.map(t => t.id),
          });
        } else {
          const rawWeights = boxWeights[item.id] || [];
          const tubsForItem: Array<{ gross_grams: number; tare_grams: number; net_grams: number; fill_variance_grams: number }> = [];
          for (let idx = 0; idx < n; idx++) {
            const raw = (rawWeights[idx] || '').trim();
            if (!raw) {
              showToast(`${item.name} Box #${idx + 1}: enter machine weight (with ${tare}g box)`, 'error');
              return;
            }
            const gross = parseScaleGrossGrams(raw, true);
            if (gross === null || gross <= tare || gross > MAX_SEALED_BOX_GROSS_GRAMS) {
              showToast(`${item.name} Box #${idx + 1}: weight must be between ${tare + 1} g and ${MAX_SEALED_BOX_GROSS_GRAMS} g`, 'error');
              return;
            }
            const net = gross - tare;
            tubsForItem.push({
              gross_grams: gross,
              tare_grams: tare,
              net_grams: net,
              fill_variance_grams: net - std,
            });
          }
          const totalNet = tubsForItem.reduce((s, t) => s + t.net_grams, 0);
          prepared.push({
            po: {
              store_id: store.id,
              item_id: item.id,
              entry_date: entryDateToUse,
              quantity: totalNet,
              boxes: n,
              movement: move,
              supplier_name: move === 'received' ? 'Warehouse' : null,
              po_reference: note.trim() || null,
              staff_member_id: staff,
            },
            newTubs: tubsForItem,
          });
        }
      } else {
        prepared.push({
          po: {
            store_id: store.id,
            item_id: item.id,
            entry_date: entryDateToUse,
            quantity: isBox(item) ? n * getFullBoxGrams(item) : fromDisplay(n, item.rista_unit, item.uom),
            boxes: isBox(item) ? n : null,
            movement: move,
            supplier_name: move === 'received' ? 'Warehouse' : null,
            po_reference: note.trim() || null,
            staff_member_id: staff,
          },
        });
      }
    }
    const preparedNonBulk = filledNonBulkIds
      .map(id => {
        const nb = nonBulkById[id];
        const n = Number(nonBulkQty[id]);
        if (!nb || isNaN(n) || n <= 0) return null;
        return {
          store_id: store.id,
          nonbulk_item_id: id,
          entry_date: entryDateToUse,
          movement: move,
          quantity: n,
          po_reference: note.trim() || null,
          staff_member_id: staff,
        };
      })
      .filter(Boolean) as Array<{
        store_id: string;
        nonbulk_item_id: string;
        entry_date: string;
        movement: Move;
        quantity: number;
        po_reference: string | null;
        staff_member_id: string;
      }>;

    if (!prepared.length && !preparedNonBulk.length) {
      showToast('All numbers are 0 — nothing to save', 'error');
      return;
    }

    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      if (prepared.length > 0) {
        const { data: insertedPOs, error } = await supabase
          .from('purchase_orders')
          .insert(prepared.map(p => ({ ...p.po, submitted_by_profile_id: user.id })))
          .select('id, item_id');
        if (error) throw error;

        // Create tracked br_bulk_tubs rows for incoming ice cream bulks
        const tubInserts: Array<Record<string, unknown>> = [];
        const outIdsToMark: string[] = [];
        prepared.forEach((p, idx) => {
          const poId = insertedPOs?.[idx]?.id ?? null;
          if (p.newTubs && p.newTubs.length > 0) {
            for (const t of p.newTubs) {
              tubInserts.push({
                store_id: store.id,
                item_id: p.po.item_id,
                purchase_order_id: poId,
                source: p.po.movement === 'transfer_in' ? 'transfer_in' : 'delivery',
                received_date: entryDateToUse,
                gross_grams: t.gross_grams,
                tare_grams: t.tare_grams,
                net_grams: t.net_grams,
                standard_grams: FULL_BOX_GRAMS,
                fill_variance_grams: t.fill_variance_grams,
                status: 'sealed',
                received_by_staff_id: staff,
                submitted_by_profile_id: user.id,
                notes: note.trim() || null,
              });
            }
          }
          if (p.outTubIds && p.outTubIds.length > 0) {
            outIdsToMark.push(...p.outTubIds);
          }
        });

        if (tubInserts.length > 0) {
          const { error: tubErr } = await supabase.from('br_bulk_tubs').insert(tubInserts);
          if (tubErr) throw tubErr;
        }
        if (outIdsToMark.length > 0) {
          const { error: outErr } = await supabase
            .from('br_bulk_tubs')
            .update({
              status: 'transferred_out',
              transferred_out_date: entryDateToUse,
              updated_at: new Date().toISOString(),
            })
            .in('id', outIdsToMark);
          if (outErr) throw outErr;
        }
      }

      if (preparedNonBulk.length > 0) {
        const { error: nbErr } = await supabase
          .from('br_nonbulk_movements')
          .insert(preparedNonBulk.map(r => ({ ...r, submitted_by_profile_id: user.id })));
        if (nbErr) throw nbErr;
      }

      const boxesCount = prepared.reduce((t, p) => t + (p.po.boxes || 0), 0);
      const totalSaved = prepared.length + preparedNonBulk.length;
      const parts: string[] = [];
      if (boxesCount > 0) parts.push(`${boxesCount} boxes`);
      if (preparedNonBulk.length > 0) parts.push(`${preparedNonBulk.length} non-bulk`);
      showToast(
        `${totalSaved} item${totalSaved > 1 ? 's' : ''} saved for ${shortDate(entryDateToUse)}${parts.length ? ` · ${parts.join(', ')}` : ''}`,
        'success'
      );
      setQty({});
      setNonBulkQty({});
      setBoxWeights({});
      setSelectedOutTubIds({});
      setNote('');
      setShowAddForm(false);
      await fetchDeliveries(store.id, isBRStore(store));
    } catch (err) {
      const m = err instanceof Error ? err.message : 'Could not save. Please try again.';
      showToast(/row-level security/i.test(m) ? 'Permission error or day locked. Ask your manager.' : m, 'error');
    } finally {
      setSaving(false);
    }
  };

  // Open edit modal (today for Store Staff, any date for Admin/Super Admin with edit rights)
  const startEdit = (d: Delivery) => {
    if (!canModifyRow(d.entry_date)) {
      showToast('Past delivery records can only be edited by an Admin with edit rights or Super Admin.', 'error');
      return;
    }
    const isBoxItem = d.boxes !== null || (d.items && Number(d.items.tare_grams || 0) > 0);
    const unit = isBoxItem ? 'boxes' : d.items ? displayUnit(d.items.rista_unit, d.items.uom) : '';
    const shownQty = d.boxes !== null
      ? d.boxes
      : d.items
      ? toDisplay(Number(d.quantity), d.items.rista_unit, d.items.uom)
      : d.quantity;

    const fullBoxGrams = getFullBoxGrams({ name: d.items?.name, full_box_grams: d.items?.full_box_grams });
    const bulkItem = isBRStore(store) && Boolean(isBoxItem) && !isRollCakeItem(d.items?.name, null);
    const linkedTubs = tubsByPO[d.id] || [];

    setEditItem({
      id: d.id,
      isNonBulk: false,
      itemId: d.item_id,
      itemName: d.items?.name || 'Item',
      isBox: Boolean(isBoxItem),
      isIceCreamBulk: bulkItem,
      fullBoxGrams,
      uom: d.items?.uom || 'grams',
      ristaUnit: d.items?.rista_unit || null,
      unit,
      entry_date: d.entry_date || today,
      qty: String(shownQty),
      tubWeights: linkedTubs.map(t => ({ id: t.id, gross: String(t.gross_grams), status: t.status })),
      movement: (d.movement as Move) || 'received',
      staff_member_id: d.staff_member_id || d.staff_members?.id || '',
      po_reference: d.po_reference || '',
    });
  };

  const startEditNonBulk = (mv: NonBulkMovement) => {
    if (!canModifyRow(mv.entry_date)) {
      showToast('Past delivery records can only be edited by an Admin with edit rights or Super Admin.', 'error');
      return;
    }
    const nb = nonBulkById[mv.nonbulk_item_id];
    const label = nb
      ? `${nb.item_name}${nb.flavour && nb.flavour.toLowerCase() !== nb.item_name.toLowerCase() ? ` — ${nb.flavour}` : ''}`
      : 'Non-Bulk Item';
    setEditItem({
      id: mv.id,
      isNonBulk: true,
      itemId: mv.nonbulk_item_id,
      itemName: label,
      isBox: false,
      isIceCreamBulk: false,
      fullBoxGrams: 0,
      uom: nb?.unit || 'pcs',
      ristaUnit: null,
      unit: nb?.unit || 'pcs',
      entry_date: mv.entry_date || today,
      qty: String(Number(mv.quantity)),
      tubWeights: [],
      movement: (mv.movement === 'wastage' ? 'transfer_out' : mv.movement) as Move,
      staff_member_id: mv.staff_member_id || '',
      po_reference: mv.po_reference || '',
    });
  };

  // Save changes to edited record
  const saveEditedItem = async () => {
    if (!editItem || !store) return;
    if (!canModifyRow(editItem.entry_date)) {
      showToast('Past delivery records can only be edited by an Admin with edit rights or Super Admin.', 'error');
      return;
    }
    const raw = (editItem.qty || '').trim();
    const n = Number(raw);
    if (raw === '' || isNaN(n) || n <= 0) {
      showToast('Enter a number above 0 (or delete the entry)', 'error');
      return;
    }
    if (editItem.isBox && !Number.isInteger(n)) {
      showToast('Enter whole boxes for ice cream', 'error');
      return;
    }
    if (!editItem.entry_date) {
      showToast('Please select a valid date', 'error');
      return;
    }

    setSavingEdit(true);
    try {
      if (editItem.isNonBulk) {
        const { error } = await supabase
          .from('br_nonbulk_movements')
          .update({
            quantity: n,
            entry_date: editItem.entry_date,
            movement: editItem.movement,
            staff_member_id: editItem.staff_member_id || null,
            po_reference: editItem.po_reference.trim() || null,
          })
          .eq('id', editItem.id);
        if (error) throw error;
        showToast(`Updated ${editItem.itemName} (${shortDate(editItem.entry_date)})`, 'success');
        setEditItem(null);
        await fetchDeliveries(store.id, isBRStore(store));
        return;
      }

      let quantity = editItem.isBox ? n * editItem.fullBoxGrams : fromDisplay(n, editItem.ristaUnit, editItem.uom);

      // If editing an ice cream bulk delivery with per-box gross weights, validate & sync br_bulk_tubs
      const parsedEditTubs: Array<{ id?: string; gross: number; net: number; status?: string }> = [];
      if (editItem.isIceCreamBulk && editItem.movement !== 'transfer_out' && editItem.tubWeights.length > 0) {
        const resized = Array.from({ length: n }, (_, idx) => editItem.tubWeights[idx] || { gross: '' });
        for (let idx = 0; idx < resized.length; idx++) {
          const gross = parseScaleGrossGrams(resized[idx].gross, true);
          if (gross === null || gross <= EMPTY_BOX_GRAMS || gross > MAX_SEALED_BOX_GROSS_GRAMS) {
            showToast(`Box #${idx + 1}: enter valid weight (${EMPTY_BOX_GRAMS + 1}–${MAX_SEALED_BOX_GROSS_GRAMS} g)`, 'error');
            setSavingEdit(false);
            return;
          }
          parsedEditTubs.push({
            id: resized[idx].id,
            gross,
            net: gross - EMPTY_BOX_GRAMS,
            status: resized[idx].status,
          });
        }
        quantity = parsedEditTubs.reduce((s, t) => s + t.net, 0);
      }

      const { error } = await supabase
        .from('purchase_orders')
        .update({
          quantity,
          boxes: editItem.isBox ? n : null,
          entry_date: editItem.entry_date,
          movement: editItem.movement,
          staff_member_id: editItem.staff_member_id || null,
          po_reference: editItem.po_reference.trim() || null,
        })
        .eq('id', editItem.id);

      if (error) throw error;

      if (parsedEditTubs.length > 0) {
        const existingIds = new Set(parsedEditTubs.map(t => t.id).filter(Boolean) as string[]);
        const origIds = (tubsByPO[editItem.id] || []).map(t => t.id);
        const removedIds = origIds.filter(id => !existingIds.has(id));
        if (removedIds.length > 0) {
          await supabase.from('br_bulk_tubs').delete().in('id', removedIds);
        }
        for (const t of parsedEditTubs) {
          if (t.id) {
            await supabase
              .from('br_bulk_tubs')
              .update({
                gross_grams: t.gross,
                net_grams: t.net,
                fill_variance_grams: t.net - FULL_BOX_GRAMS,
                received_date: editItem.entry_date,
                updated_at: new Date().toISOString(),
              })
              .eq('id', t.id);
          } else {
            const { data: { user } } = await supabase.auth.getUser();
            await supabase.from('br_bulk_tubs').insert({
              store_id: store.id,
              item_id: editItem.itemId,
              purchase_order_id: editItem.id,
              source: editItem.movement === 'transfer_in' ? 'transfer_in' : 'delivery',
              received_date: editItem.entry_date,
              gross_grams: t.gross,
              tare_grams: EMPTY_BOX_GRAMS,
              net_grams: t.net,
              standard_grams: FULL_BOX_GRAMS,
              fill_variance_grams: t.net - FULL_BOX_GRAMS,
              status: 'sealed',
              received_by_staff_id: editItem.staff_member_id || null,
              submitted_by_profile_id: user?.id || null,
            });
          }
        }
      }

      showToast(`Updated ${editItem.itemName} (${shortDate(editItem.entry_date)})`, 'success');
      setEditItem(null);
      await fetchDeliveries(store.id, isBRStore(store));
    } catch (err) {
      const m = err instanceof Error ? err.message : 'Could not update delivery.';
      showToast(/row-level security/i.test(m) ? 'Permission error or day locked. Ask your manager.' : m, 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  // Delete delivery entry (today for Store Staff, any date for Admin/Super Admin with edit rights)
  const remove = async (d: Delivery) => {
    if (!canModifyRow(d.entry_date)) {
      showToast('Past delivery records can only be deleted by an Admin with edit rights or Super Admin.', 'error');
      return;
    }
    if (!store || !confirm(`Delete delivery of ${d.items?.name || 'this item'} on ${shortDate(d.entry_date)}?`)) return;
    try {
      const { error } = await supabase.from('purchase_orders').delete().eq('id', d.id);
      if (error) throw error;
      showToast('Delivery entry removed', 'success');
      await fetchDeliveries(store.id, isBRStore(store));
    } catch (err) {
      const m = err instanceof Error ? err.message : 'Could not delete.';
      showToast(/row-level security/i.test(m) ? 'Permission error or day locked. Ask your manager.' : m, 'error');
    }
  };

  const removeNonBulk = async (mv: NonBulkMovement) => {
    if (!canModifyRow(mv.entry_date)) {
      showToast('Past delivery records can only be deleted by an Admin with edit rights or Super Admin.', 'error');
      return;
    }
    const nb = nonBulkById[mv.nonbulk_item_id];
    if (!store || !confirm(`Delete inward entry of ${nb?.item_name || 'this item'} on ${shortDate(mv.entry_date)}?`)) return;
    try {
      const { error } = await supabase.from('br_nonbulk_movements').delete().eq('id', mv.id);
      if (error) throw error;
      showToast('Non-bulk entry removed', 'success');
      await fetchDeliveries(store.id, isBRStore(store));
    } catch (err) {
      const m = err instanceof Error ? err.message : 'Could not delete.';
      showToast(/row-level security/i.test(m) ? 'Permission error or day locked. Ask your manager.' : m, 'error');
    }
  };

  if (storeLoading || (loading && store)) return <div className={styles.spinner}></div>;
  if (!store) return <div className={styles.container}>No store is assigned to this login. Please contact your manager.</div>;

  const brStore = isBRStore(store);
  const term = search.trim().toLowerCase();
  const shown = items.filter(i => {
    if (brStore) {
      const isRC = isRollCakeItem(i.name, i.category_name);
      if (catFilter !== 'All') {
        if (catFilter === 'Ice Cream Bulk' && isRC) return false;
        if (catFilter === 'Cakes' && !isRC) return false;
        if (catFilter !== 'Ice Cream Bulk' && catFilter !== 'Cakes') return false;
      }
    }
    return !term || i.name.toLowerCase().includes(term) || (i.category_name || '').toLowerCase().includes(term);
  });
  const shownNonBulk = brStore
    ? nonBulkItems.filter(nb => {
        if (catFilter !== 'All' && nb.category_group !== catFilter) return false;
        if (!term) return true;
        return (
          nb.item_name.toLowerCase().includes(term) ||
          nb.flavour.toLowerCase().includes(term) ||
          nb.sub_category.toLowerCase().includes(term) ||
          nb.category_group.toLowerCase().includes(term)
        );
      })
    : [];
  const anyBox = items.some(isBox);

  const renderCategoryPills = () => {
    if (!brStore || nonBulkItems.length === 0) return null;
    const countEnteredForCat = (cat: string) => {
      if (cat === 'All') return totalFilledCount;
      let c = 0;
      if (cat === 'Ice Cream Bulk' || cat === 'Cakes') {
        for (const id of filledIds) {
          const it = items.find(x => x.id === id);
          if (!it) continue;
          const isRC = isRollCakeItem(it.name, it.category_name);
          if (cat === 'Ice Cream Bulk' && !isRC) c++;
          if (cat === 'Cakes' && isRC) c++;
        }
      }
      for (const id of filledNonBulkIds) {
        const nb = nonBulkById[id];
        if (nb && nb.category_group === cat) c++;
      }
      return c;
    };
    return (
      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
        {BR_INWARD_CATS.map(cat => {
          const active = catFilter === cat;
          const entered = countEnteredForCat(cat);
          const meta = STOCK_CATEGORY_META[cat];
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCatFilter(cat)}
              style={{
                padding: '0.35rem 0.72rem',
                borderRadius: '999px',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                background: active ? 'var(--accent-primary)' : 'var(--bg-secondary)',
                color: active ? '#fff' : 'var(--text-primary)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
              }}
            >
              {meta ? <span>{meta.icon}</span> : null}
              <span>{cat}</span>
              {entered > 0 && (
                <span style={{
                  fontSize: '0.7rem',
                  padding: '0.05rem 0.4rem',
                  borderRadius: '999px',
                  background: active ? 'rgba(255,255,255,0.25)' : 'rgba(16,185,129,0.2)',
                  color: active ? '#fff' : '#6ee7b7',
                }}>
                  {entered}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const renderNonBulkEntryRow = (nb: NonBulkStockItem) => {
    const v = nonBulkQty[nb.id] ?? '';
    const unitHint = nb.pack_size > 1 ? `${nb.unit} (1 pack = ${nb.pack_size}${nb.unit})` : nb.unit;
    const displayName =
      nb.flavour && nb.flavour.toLowerCase() !== nb.item_name.toLowerCase()
        ? `${nb.item_name} — ${nb.flavour}`
        : nb.item_name;
    const meta = STOCK_CATEGORY_META[nb.category_group];
    return (
      <div key={`nb-${nb.id}`} className={styles.itemRow} style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.35rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div className={styles.itemInfo}>
            <span className={styles.itemName}>
              {meta ? `${meta.icon} ` : ''}{displayName}
            </span>
            <span className={styles.badge}>{nb.sub_category} · {unitHint}</span>
          </div>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            className={styles.input}
            style={{ maxWidth: 110 }}
            value={v}
            placeholder={`0 ${nb.unit}`}
            aria-label={`${displayName} quantity received`}
            onChange={e => setNonBulkQty(prev => ({ ...prev, [nb.id]: e.target.value }))}
            onWheel={e => e.currentTarget.blur()}
          />
        </div>
      </div>
    );
  };

  const renderNonBulkTableRows = (entries: NonBulkMovement[], showActionsCol: boolean) =>
    entries.map(mv => {
      const nb = nonBulkById[mv.nonbulk_item_id];
      const label = nb
        ? `${nb.item_name}${nb.flavour && nb.flavour.toLowerCase() !== nb.item_name.toLowerCase() ? ` — ${nb.flavour}` : ''}`
        : 'Non-Bulk Item';
      const isOut = mv.movement === 'transfer_out' || mv.movement === 'wastage';
      const canDel = canModifyRow(mv.entry_date);
      return (
        <tr key={`nb-mv-${mv.id}`}>
          <td>{formatTime(mv.created_at)}</td>
          <td style={{ fontWeight: 600 }}>
            <div>{label}</div>
            {nb && (
              <span style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
                {STOCK_CATEGORY_META[nb.category_group]?.icon || '📦'} {nb.category_group} · {nb.sub_category}
              </span>
            )}
          </td>
          <td>
            <span
              className={styles.badge}
              style={{
                background: isOut ? 'rgba(255,23,68,0.15)' : 'rgba(0,200,83,0.12)',
                color: isOut ? 'var(--danger)' : 'var(--success)',
              }}
            >
              {mv.movement === 'transfer_out'
                ? 'Transfer out'
                : mv.movement === 'transfer_in'
                  ? 'Transfer in'
                  : mv.movement === 'wastage'
                    ? 'Wastage'
                    : 'Received'}
            </span>
          </td>
          <td style={{ fontWeight: 600 }}>
            {Number(mv.quantity).toLocaleString('en-IN')} {nb?.unit || 'pcs'}
          </td>
          <td>{mv.staff_members?.name || '—'}</td>
          <td style={{ color: mv.po_reference ? 'inherit' : 'var(--text-secondary)' }}>{mv.po_reference || '—'}</td>
          {showActionsCol && (
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              {canEdit && (
                <button
                  onClick={() => startEditNonBulk(mv)}
                  style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', marginRight: '0.85rem', fontWeight: 600 }}
                >
                  Edit
                </button>
              )}
              {canDel ? (
                <button
                  onClick={() => removeNonBulk(mv)}
                  style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontWeight: 600 }}
                >
                  Delete
                </button>
              ) : (
                !canEdit && <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Locked</span>
              )}
            </td>
          )}
        </tr>
      );
    });

  const renderItemEntryRow = (i: Item) => {
    const v = qty[i.id] ?? '';
    const n = Number(v);
    const bulk = isIceCreamBulk(i);
    const weights = boxWeights[i.id] || [];
    const availSealed = sealedTubsByItem[i.id] || [];
    const pickedOut = selectedOutTubIds[i.id] || [];
    const tare = Number(i.tare_grams) > 0 ? Number(i.tare_grams) : EMPTY_BOX_GRAMS;

    // Live net preview for incoming weighed ice cream bulks
    let totalNet = 0;
    let validCount = 0;
    if (bulk && move !== 'transfer_out' && n > 0) {
      for (let idx = 0; idx < n; idx++) {
        const g = parseScaleGrossGrams(weights[idx] || '', true);
        if (g !== null && g > tare) {
          totalNet += g - tare;
          validCount++;
        }
      }
    }
    const stdTotal = n > 0 ? n * getFullBoxGrams(i) : 0;
    const fillDiff = validCount === n && n > 0 ? totalNet - stdTotal : null;

    return (
      <div key={i.id} className={styles.itemRow} style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div className={styles.itemInfo}>
            <span className={styles.itemName}>{i.name}</span>
            <span className={styles.badge}>{isBox(i) ? 'boxes' : displayUnit(i.rista_unit, i.uom)}</span>
          </div>
          <input
            type="number"
            inputMode={isBox(i) ? 'numeric' : 'decimal'}
            min="0"
            step={isBox(i) ? 1 : 'any'}
            className={styles.input}
            style={{ maxWidth: 110 }}
            value={v}
            placeholder="0"
            aria-label={`${i.name} ${isBox(i) ? 'packed boxes' : 'quantity'} received`}
            onChange={e => handleQtyChange(i, e.target.value)}
            onWheel={e => e.currentTarget.blur()}
          />
        </div>

        {/* Incoming Ice Cream Bulk: Per-box machine (gross) weights */}
        {bulk && move !== 'transfer_out' && Number.isInteger(n) && n > 0 && (
          <div style={{ padding: '0.6rem 0.75rem', background: 'rgba(95,107,255,0.06)', border: '1px solid rgba(95,107,255,0.22)', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              ⚖️ Enter <strong>machine weight (with {tare}g box)</strong> for each bulk &amp; write it on the box:
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '0.5rem' }}>
              {Array.from({ length: n }).map((_, idx) => {
                const rawW = weights[idx] ?? '';
                const parsedG = rawW.trim() ? parseScaleGrossGrams(rawW, true) : null;
                const netG = parsedG !== null && parsedG > tare ? parsedG - tare : null;
                return (
                  <label key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                    <span>Box #{idx + 1} (scale g)</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="any"
                      min="0"
                      className={styles.input}
                      style={{ padding: '0.45rem 0.6rem', fontSize: '0.88rem' }}
                      placeholder="e.g. 2730"
                      value={rawW}
                      onChange={e => handleBoxWeightChange(i.id, idx, e.target.value)}
                      onWheel={e => e.currentTarget.blur()}
                    />
                    {netG !== null && (
                      <span style={{ fontSize: '0.72rem', color: netG >= FULL_BOX_GRAMS ? '#69f0ae' : '#ffb74d' }}>
                        Net {netG} g ({netG - FULL_BOX_GRAMS >= 0 ? '+' : ''}{netG - FULL_BOX_GRAMS} g)
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            {validCount > 0 && (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                Total net: {(totalNet / 1000).toFixed(2)} kg ({totalNet} g)
                {fillDiff !== null && (
                  <span style={{ marginLeft: '0.45rem', color: fillDiff >= 0 ? '#69f0ae' : '#ff8a80' }}>
                    ({fillDiff >= 0 ? '+' : ''}{fillDiff} g vs std)
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Transfer OUT Ice Cream Bulk: Pick which sealed box(es) are leaving */}
        {bulk && move === 'transfer_out' && availSealed.length > 0 && (
          <div style={{ padding: '0.55rem 0.7rem', background: 'rgba(255,23,68,0.06)', border: '1px solid rgba(255,23,68,0.22)', borderRadius: '8px' }}>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
              Tap the sealed box(es) being transferred out (weight written on box):
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {availSealed.map(t => {
                const picked = pickedOut.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleOutTub(i.id, t.id)}
                    style={{
                      padding: '0.3rem 0.65rem',
                      borderRadius: '999px',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: picked ? '1px solid #ef4444' : '1px solid var(--border-color)',
                      background: picked ? 'rgba(239,68,68,0.22)' : 'var(--bg-secondary)',
                      color: picked ? '#fecaca' : 'var(--text-primary)',
                    }}
                  >
                    {picked ? '✓ ' : ''}{Math.round(t.gross_grams)}g ({Math.round(t.net_grams)}g net)
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Non-bulk box items (Roll Cakes) */}
        {isBox(i) && !bulk && v.trim() !== '' && n > 0 && (
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            = {(n * getFullBoxGrams(i) / 1000).toFixed(2)} kg
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={styles.container}>
      <header className={styles.header} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 className={styles.title}>🚚 Stock Received &amp; Deliveries</h1>
          <p className={styles.subtitle}>
            {store.name} · View dates stock was received, browse individual deliveries, or record arrivals
          </p>
        </div>
        <Link href="/store" className={styles.backLink}>← Back</Link>
      </header>

      <StockTabs />

      {/* Main Mode Navigation Bar */}
      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          onClick={() => {
            setViewMode('dates');
            setShowAddForm(false);
          }}
          style={{
            padding: '0.55rem 1.25rem',
            borderRadius: '8px',
            border: viewMode === 'dates' || viewMode === 'date_detail' ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
            background: viewMode === 'dates' || viewMode === 'date_detail' ? 'var(--accent-primary)' : 'var(--bg-secondary)',
            color: viewMode === 'dates' || viewMode === 'date_detail' ? '#fff' : 'var(--text-primary)',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: '0.9rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.4rem',
          }}
        >
          <span>📅</span>
          <span>Dates Stock Received ({dateGroups.length} days)</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setSelectedDate(today);
            setViewMode('today');
            setShowAddForm(true);
          }}
          style={{
            padding: '0.55rem 1.25rem',
            borderRadius: '8px',
            border: viewMode === 'today' ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
            background: viewMode === 'today' ? 'var(--accent-primary)' : 'var(--bg-secondary)',
            color: viewMode === 'today' ? '#fff' : 'var(--text-primary)',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: '0.9rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.4rem',
          }}
        >
          <span>📥</span>
          <span>Receive Today&apos;s Stock</span>
        </button>

        {canEdit && (
          <span style={{ marginLeft: 'auto', fontSize: '0.78rem', color: '#ffb74d', fontWeight: 600, background: 'rgba(255,160,0,0.12)', padding: '0.3rem 0.65rem', borderRadius: '6px' }}>
            👑 Admin Editing Enabled
          </span>
        )}
      </div>

      {/* VIEW 1: LIST OF ALL DATES STOCK WAS RECEIVED */}
      {viewMode === 'dates' && (
        <div className={styles.card} style={{ padding: '1.5rem', marginBottom: '2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <h2 className={styles.title} style={{ fontSize: '1.3rem', margin: 0 }}>📅 All Dates Stock Was Received</h2>
              <p className={styles.subtitle}>Click any date below to see all flavours and quantities received on that day</p>
            </div>

            {/* Quick date picker to log missing delivery for a past date */}
            {canEdit && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Log missing date:</span>
                <input
                  type="date"
                  value={customNewDate}
                  max={today}
                  onChange={e => setCustomNewDate(e.target.value)}
                  style={{ padding: '0.4rem 0.65rem', borderRadius: '6px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', color: 'var(--text-primary)', fontSize: '0.84rem' }}
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!customNewDate) {
                      showToast('Please pick a date first', 'error');
                      return;
                    }
                    handleOpenDate(customNewDate);
                    setShowAddForm(true);
                  }}
                  style={{
                    padding: '0.45rem 0.9rem',
                    background: 'var(--accent-primary)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    fontSize: '0.84rem',
                  }}
                >
                  + Add Stock for Date
                </button>
              </div>
            )}
          </div>

          {/* Search bar */}
          <div style={{ marginBottom: '1.25rem' }}>
            <input
              type="text"
              className={styles.input}
              placeholder="Search by date (e.g. 24 Oct), flavour name, receiver, or challan…"
              value={dateSearch}
              onChange={e => setDateSearch(e.target.value)}
            />
          </div>

          {/* List of Dates */}
          {filteredDateGroups.length === 0 ? (
            <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
              <p style={{ fontSize: '1.05rem', margin: 0 }}>No delivery dates found{dateSearch ? ' matching your search' : ' yet'}.</p>
              <button
                type="button"
                onClick={() => {
                  setSelectedDate(today);
                  setViewMode('today');
                  setShowAddForm(true);
                }}
                style={{
                  marginTop: '1rem',
                  padding: '0.55rem 1.25rem',
                  background: 'var(--accent-primary)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                + Record Today&apos;s Stock
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '0.85rem' }}>
              {filteredDateGroups.map(group => {
                const isToday = group.date === today;
                return (
                  <div
                    key={group.date}
                    onClick={() => handleOpenDate(group.date)}
                    style={{
                      background: 'var(--bg-secondary)',
                      border: isToday ? '1px solid rgba(0,200,83,0.35)' : '1px solid var(--border-color)',
                      borderRadius: '10px',
                      padding: '1.1rem 1.35rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease-in-out',
                    }}
                    onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--accent-primary)')}
                    onMouseLeave={e => (e.currentTarget.style.borderColor = isToday ? 'rgba(0,200,83,0.35)' : 'var(--border-color)')}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                        <span style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {displayDate(group.date)}
                        </span>
                        {isToday && (
                          <span style={{ fontSize: '0.72rem', padding: '0.15rem 0.55rem', borderRadius: '999px', background: 'rgba(0,200,83,0.18)', color: '#69f0ae', fontWeight: 600 }}>
                            Today / Active Shift
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.35rem', fontSize: '0.88rem', color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                          📦 {group.count} item{group.count === 1 ? '' : 's'}
                        </span>
                        {group.totalBoxes !== 0 && (
                          <span style={{ fontWeight: 600 }}>
                            🍨 {group.totalBoxes} packed box{Math.abs(group.totalBoxes) === 1 ? '' : 'es'} ({group.totalKg.toFixed(2)} kg)
                          </span>
                        )}
                        {group.nbCount > 0 && (
                          <span style={{ fontWeight: 600, color: '#6ee7b7' }}>
                            🍡 {group.nbCount} non-bulk item{group.nbCount === 1 ? '' : 's'}
                          </span>
                        )}
                        {group.receivers.length > 0 && (
                          <span>👤 Received by {group.receivers.join(', ')}</span>
                        )}
                        {group.notes.length > 0 && (
                          <span style={{ color: 'var(--text-secondary)' }}>📝 {group.notes.join(' · ')}</span>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: '0.9rem', color: 'var(--accent-primary)', fontWeight: 600 }}>
                        View Stock →
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* VIEW 2: DETAILS OF DELIVERIES FOR THE SELECTED DATE */}
      {viewMode === 'date_detail' && (
        <div>
          {/* Back button and Date Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
            <button
              type="button"
              onClick={() => setViewMode('dates')}
              style={{
                background: 'transparent',
                border: '1px solid var(--border-color)',
                color: 'var(--text-primary)',
                padding: '0.5rem 1rem',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '0.88rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                fontWeight: 600,
              }}
            >
              ← Back to All Dates
            </button>

            <div style={{ display: 'flex', gap: '0.5rem' }}>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setShowAddForm(!showAddForm)}
                  style={{
                    padding: '0.5rem 1.1rem',
                    borderRadius: '8px',
                    background: showAddForm ? 'var(--bg-secondary)' : 'var(--accent-primary)',
                    color: '#fff',
                    border: '1px solid var(--border-color)',
                    fontWeight: 600,
                    cursor: 'pointer',
                    fontSize: '0.88rem',
                  }}
                >
                  {showAddForm ? '✕ Close Entry Form' : `+ Add Missing Item to ${shortDate(selectedDate)}`}
                </button>
              )}
            </div>
          </div>

          {/* Date Summary Card */}
          <div className={styles.card} style={{
            marginBottom: '1.5rem',
            padding: '1.25rem 1.5rem',
            background: 'linear-gradient(90deg, rgba(95,107,255,0.10), rgba(0,200,83,0.05))',
            border: '1px solid rgba(95,107,255,0.3)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
              <div>
                <span style={{ fontSize: '0.78rem', color: '#9aa4ff', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Viewing Stock Received For:
                </span>
                <div style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: '0.2rem' }}>
                  {displayDate(selectedDate)}
                  {selectedDate === today && (
                    <span style={{ marginLeft: '0.65rem', fontSize: '0.75rem', padding: '0.2rem 0.55rem', borderRadius: '999px', background: 'rgba(0,200,83,0.18)', color: '#69f0ae', fontWeight: 600 }}>
                      Active Shift
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Items Received</div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{selectedDateEntries.length + selectedDateNonBulk.length}</div>
                </div>
                {selectedDateEntries.some(d => (d.boxes || 0) > 0) && (
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total Boxes</div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--accent-primary)' }}>
                      {selectedDateEntries.reduce((s, d) => s + (d.boxes || 0), 0)}
                    </div>
                  </div>
                )}
                {selectedDateEntries.some(d => d.items?.uom === 'grams') && (
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Net Weight</div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                      {(selectedDateEntries.reduce((s, d) => {
                        if (d.items?.uom !== 'grams') return s;
                        const sign = d.movement === 'transfer_out' ? -1 : 1;
                        return s + sign * Number(d.quantity || 0);
                      }, 0) / 1000).toFixed(2)} kg
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Form to add missing items to this specific date */}
          {showAddForm && (
            <div className={styles.card} style={{ padding: '1.5rem', marginBottom: '2rem', border: '1px solid var(--accent-primary)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.15rem', color: 'var(--accent-primary)' }}>
                  ✍️ Add Items Received on {displayDate(selectedDate)}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '1.1rem' }}
                >
                  ✕
                </button>
              </div>

              <div className={styles.controls} style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                <select className={styles.select} value={move} onChange={e => setMove(e.target.value as Move)}>
                  {MOVES.map(m => <option key={m.v} value={m.v}>{m.label}</option>)}
                </select>
                <select className={styles.select} value={staff} onChange={e => setStaff(e.target.value)}>
                  <option value="">Who received it? *</option>
                  {staffList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <input
                  type="text"
                  className={styles.input}
                  style={{ flex: 1, minWidth: 160 }}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder="Challan # / PO Note (optional)"
                />
              </div>

              {renderCategoryPills()}

              <input
                className={styles.input}
                style={{ width: '100%', marginBottom: '1rem' }}
                placeholder={brStore ? 'Search any bulk flavour, stick, cake, 700ml/450ml tub, brownie, syrup…' : 'Search flavour / item to enter…'}
                value={search}
                onChange={e => setSearch(e.target.value)}
              />

              <div className={styles.formContainer}>
                <div className={styles.itemGrid}>
                  {shown.map(i => renderItemEntryRow(i))}
                  {shownNonBulk.map(nb => renderNonBulkEntryRow(nb))}
                </div>
              </div>

              <div className={styles.submitArea} style={{ marginTop: '1.25rem' }}>
                <p className={styles.statusText}>{totalFilledCount} item{totalFilledCount === 1 ? '' : 's'} entered for {shortDate(selectedDate)}</p>
                <button className={styles.button} onClick={saveAll} disabled={saving || !totalFilledCount}>
                  {saving ? 'Saving…' : `Save ${totalFilledCount || ''} item${totalFilledCount === 1 ? '' : 's'} for ${shortDate(selectedDate)}`}
                </button>
              </div>
            </div>
          )}

          {/* Table of all items received on this day */}
          <div className={styles.card} style={{ padding: '1.5rem' }}>
            <h3 style={{ margin: '0 0 1rem 0', fontSize: '1.2rem' }}>
              Stock Received on this Day ({selectedDateEntries.length + selectedDateNonBulk.length} entries)
            </h3>

            {selectedDateEntries.length === 0 && selectedDateNonBulk.length === 0 ? (
              <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                <p style={{ margin: 0 }}>No stock was recorded for this day yet.</p>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setShowAddForm(true)}
                    style={{
                      marginTop: '0.75rem',
                      padding: '0.5rem 1rem',
                      background: 'var(--accent-primary)',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '6px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    + Add Missing Delivery for this Day
                  </button>
                )}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Flavour / Item</th>
                      <th>Type</th>
                      <th>Quantity Received</th>
                      <th>Received By</th>
                      <th>Challan / Note</th>
                      {(canEdit || selectedDateEntries.some(d => canModifyRow(d.entry_date)) || selectedDateNonBulk.some(m => canModifyRow(m.entry_date))) && <th style={{ textAlign: 'right' }}>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDateEntries.map(d => {
                      const isBoxItem = d.boxes !== null || (d.items && Number(d.items.tare_grams || 0) > 0);
                      const shownQty = d.boxes !== null ? d.boxes : d.items ? toDisplay(Number(d.quantity), d.items.rista_unit, d.items.uom) : d.quantity;
                      const unit = isBoxItem ? 'boxes' : d.items ? displayUnit(d.items.rista_unit, d.items.uom) : '';
                      const canMod = canModifyRow(d.entry_date);
                      return (
                        <tr key={d.id}>
                          <td>{formatTime(d.created_at)}</td>
                          <td style={{ fontWeight: 600 }}>{d.items?.name || '—'}</td>
                          <td>
                            <span className={styles.badge} style={{ background: d.movement === 'transfer_out' ? 'rgba(255,23,68,0.15)' : 'rgba(0,200,83,0.12)', color: d.movement === 'transfer_out' ? 'var(--danger)' : 'var(--success)' }}>
                              {d.movement === 'transfer_out' ? 'Transfer out' : d.movement === 'transfer_in' ? 'Transfer in' : 'Received'}
                            </span>
                          </td>
                          <td style={{ fontWeight: 600 }}>
                            {shownQty} {unit}
                            {isBoxItem && <span style={{ color: 'var(--text-secondary)', fontWeight: 400, marginLeft: '0.4rem', fontSize: '0.85rem' }}>= {(Number(d.quantity) / 1000).toFixed(2)} kg</span>}
                            {(tubsByPO[d.id]?.length ?? 0) > 0 && (
                              <div style={{ fontSize: '0.75rem', fontWeight: 500, color: '#9aa4ff', marginTop: '0.15rem' }}>
                                📦 {tubsByPO[d.id].map(t => `${Math.round(t.gross_grams)}g`).join(', ')}
                                {(() => {
                                  const fv = tubsByPO[d.id].reduce((s, t) => s + Number(t.fill_variance_grams || 0), 0);
                                  return fv !== 0 ? (
                                    <span style={{ marginLeft: '0.35rem', color: fv > 0 ? '#69f0ae' : '#ff8a80' }}>
                                      ({fv > 0 ? '+' : ''}{Math.round(fv)}g vs std)
                                    </span>
                                  ) : null;
                                })()}
                              </div>
                            )}
                          </td>
                          <td>{d.staff_members?.name || '—'}</td>
                          <td style={{ color: d.po_reference ? 'inherit' : 'var(--text-secondary)' }}>{d.po_reference || '—'}</td>
                          {(canEdit || selectedDateEntries.some(x => canModifyRow(x.entry_date)) || selectedDateNonBulk.some(m => canModifyRow(m.entry_date))) && (
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              {canMod ? (
                                <>
                                  <button
                                    onClick={() => startEdit(d)}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', marginRight: '0.85rem', fontWeight: 600 }}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    onClick={() => remove(d)}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontWeight: 600 }}
                                  >
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Locked</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    {renderNonBulkTableRows(
                      selectedDateNonBulk,
                      canEdit || selectedDateEntries.some(x => canModifyRow(x.entry_date)) || selectedDateNonBulk.some(m => canModifyRow(m.entry_date))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW 3: TODAY'S STOCK ENTRY (Quick entry for active shift) */}
      {viewMode === 'today' && (
        <>
          <p className={styles.statusText} style={{ marginBottom: '1rem' }}>
            When stock arrives today, type the quantity next to <strong>every item that was received</strong> and press Save once.
            {anyBox && <> Ice cream bulks: enter boxes + <strong>machine weight (with {EMPTY_BOX_GRAMS}g box)</strong> for each bulk &amp; write it on the box. Roll cake: fixed 900 g (Iranian 637 g).</>}
          </p>

          <div className={styles.controls} style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
            <select className={styles.select} value={move} onChange={e => setMove(e.target.value as Move)}>
              {MOVES.map(m => <option key={m.v} value={m.v}>{m.label}</option>)}
            </select>
            <select className={styles.select} value={staff} onChange={e => setStaff(e.target.value)}>
              <option value="">Who received it? *</option>
              {staffList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input
              type="text"
              className={styles.input}
              style={{ flex: 1, minWidth: 160 }}
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder="Challan # / PO Note (optional)"
            />
          </div>

          {renderCategoryPills()}

          <input
            className={styles.input}
            style={{ width: '100%', marginBottom: '1rem' }}
            placeholder={brStore ? 'Search any bulk flavour, stick, cake, 700ml/450ml tub, brownie, syrup…' : 'Search flavour / item to enter…'}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />

          {items.length === 0 && nonBulkItems.length === 0 && <p className={styles.statusText}>No items set up yet — ask your manager.</p>}

          <div className={styles.formContainer}>
            <div className={styles.itemGrid}>
              {shown.map(i => renderItemEntryRow(i))}
              {shownNonBulk.map(nb => renderNonBulkEntryRow(nb))}
            </div>
          </div>

          {(items.length > 0 || nonBulkItems.length > 0) && (
            <div className={styles.submitArea} style={{ marginTop: '1.25rem' }}>
              <p className={styles.statusText}>{totalFilledCount} item{totalFilledCount === 1 ? '' : 's'} entered for {shortDate(today)}</p>
              <button className={styles.button} onClick={saveAll} disabled={saving || !totalFilledCount}>
                {saving ? 'Saving…' : `Save ${totalFilledCount || ''} item${totalFilledCount === 1 ? '' : 's'} for ${shortDate(today)}`}
              </button>
            </div>
          )}

          {/* Today's Entries Table */}
          <div className={styles.tableContainer} style={{ marginTop: '2.5rem' }}>
            <h2 className={styles.title} style={{ fontSize: '1.25rem', marginBottom: '1rem' }}>
              Received Today ({selectedDateEntries.length + selectedDateNonBulk.length})
            </h2>

            {selectedDateEntries.length === 0 && selectedDateNonBulk.length === 0 ? (
              <p className={styles.statusText}>Nothing received today yet.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Flavour / Item</th>
                      <th>Type</th>
                      <th>Quantity</th>
                      <th>By</th>
                      <th>Challan / Note</th>
                      {(canEdit || selectedDateEntries.some(d => canModifyRow(d.entry_date)) || selectedDateNonBulk.some(m => canModifyRow(m.entry_date))) && <th style={{ textAlign: 'right' }}>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDateEntries.map(d => {
                      const isBoxItem = d.boxes !== null || (d.items && Number(d.items.tare_grams || 0) > 0);
                      const shownQty = d.boxes !== null ? d.boxes : d.items ? toDisplay(Number(d.quantity), d.items.rista_unit, d.items.uom) : d.quantity;
                      const unit = isBoxItem ? 'boxes' : d.items ? displayUnit(d.items.rista_unit, d.items.uom) : '';
                      const canMod = canModifyRow(d.entry_date);
                      return (
                        <tr key={d.id}>
                          <td>{formatTime(d.created_at)}</td>
                          <td style={{ fontWeight: 600 }}>{d.items?.name || '—'}</td>
                          <td>
                            <span className={styles.badge} style={{ background: d.movement === 'transfer_out' ? 'rgba(255,23,68,0.15)' : 'rgba(0,200,83,0.12)', color: d.movement === 'transfer_out' ? 'var(--danger)' : 'var(--success)' }}>
                              {d.movement === 'transfer_out' ? 'Transfer out' : d.movement === 'transfer_in' ? 'Transfer in' : 'Received'}
                            </span>
                          </td>
                          <td style={{ fontWeight: 600 }}>
                            {shownQty} {unit}
                            {isBoxItem && <span style={{ color: 'var(--text-secondary)', fontWeight: 400, marginLeft: '0.4rem', fontSize: '0.85rem' }}>= {(Number(d.quantity) / 1000).toFixed(2)} kg</span>}
                            {(tubsByPO[d.id]?.length ?? 0) > 0 && (
                              <div style={{ fontSize: '0.75rem', fontWeight: 500, color: '#9aa4ff', marginTop: '0.15rem' }}>
                                📦 {tubsByPO[d.id].map(t => `${Math.round(t.gross_grams)}g`).join(', ')}
                                {(() => {
                                  const fv = tubsByPO[d.id].reduce((s, t) => s + Number(t.fill_variance_grams || 0), 0);
                                  return fv !== 0 ? (
                                    <span style={{ marginLeft: '0.35rem', color: fv > 0 ? '#69f0ae' : '#ff8a80' }}>
                                      ({fv > 0 ? '+' : ''}{Math.round(fv)}g vs std)
                                    </span>
                                  ) : null;
                                })()}
                              </div>
                            )}
                          </td>
                          <td>{d.staff_members?.name || '—'}</td>
                          <td style={{ color: d.po_reference ? 'inherit' : 'var(--text-secondary)' }}>{d.po_reference || '—'}</td>
                          {(canEdit || selectedDateEntries.some(x => canModifyRow(x.entry_date)) || selectedDateNonBulk.some(m => canModifyRow(m.entry_date))) && (
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              {canMod && (
                                <>
                                  <button
                                    onClick={() => startEdit(d)}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', marginRight: '0.85rem', fontWeight: 600 }}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    onClick={() => remove(d)}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontWeight: 600 }}
                                  >
                                    Delete
                                  </button>
                                </>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    {renderNonBulkTableRows(
                      selectedDateNonBulk,
                      canEdit || selectedDateEntries.some(x => canModifyRow(x.entry_date)) || selectedDateNonBulk.some(m => canModifyRow(m.entry_date))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* EDIT MODAL: Store staff can edit today's shift; Editors can edit any date */}
      {editItem && canModifyRow(editItem.entry_date) && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.7)',
          backdropFilter: 'blur(3px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '1rem',
        }}>
          <div style={{
            background: 'var(--bg-card, #1a1a24)',
            border: '1px solid var(--border-color)',
            borderRadius: '12px',
            maxWidth: '520px',
            width: '100%',
            padding: '1.75rem',
            boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.25rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.25rem', color: 'var(--text-primary)' }}>✏️ Update Delivery Record</h3>
                <div style={{ fontSize: '0.95rem', color: 'var(--accent-primary)', fontWeight: 600, marginTop: '0.25rem' }}>
                  {editItem.itemName}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditItem(null)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', fontSize: '1.25rem', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'grid', gap: '1rem' }}>
              {/* Day Received */}
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                  Received Date (Booking Day) *
                </label>
                <input
                  type="date"
                  className={styles.input}
                  value={editItem.entry_date}
                  max={today}
                  disabled={!canEdit}
                  onChange={e => canEdit && setEditItem({ ...editItem, entry_date: e.target.value })}
                  aria-label="Edit delivery date"
                />
              </div>

              {/* Quantity */}
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                  Quantity ({editItem.unit}) *
                </label>
                <input
                  type="number"
                  step={editItem.isBox ? 1 : 'any'}
                  min="0"
                  className={styles.input}
                  value={editItem.qty}
                  onChange={e => {
                    const nextQty = e.target.value;
                    if (editItem.isIceCreamBulk && editItem.tubWeights.length > 0) {
                      const count = Math.max(0, Math.min(30, parseInt(nextQty, 10) || 0));
                      const resized = Array.from({ length: count }, (_, idx) => editItem.tubWeights[idx] || { gross: '' });
                      setEditItem({ ...editItem, qty: nextQty, tubWeights: resized });
                    } else {
                      setEditItem({ ...editItem, qty: nextQty });
                    }
                  }}
                  aria-label="Edit quantity"
                />
                {editItem.isIceCreamBulk && editItem.movement !== 'transfer_out' && editItem.tubWeights.length > 0 ? (
                  <div style={{ marginTop: '0.6rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '0.5rem' }}>
                    {editItem.tubWeights.map((tw, idx) => (
                      <label key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                        Box #{idx + 1} (scale g)
                        <input
                          type="number"
                          inputMode="decimal"
                          className={styles.input}
                          value={tw.gross}
                          onChange={e => {
                            const next = [...editItem.tubWeights];
                            next[idx] = { ...next[idx], gross: e.target.value.replace(/[^0-9.]/g, '') };
                            setEditItem({ ...editItem, tubWeights: next });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                ) : editItem.isBox && Number(editItem.qty) > 0 ? (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    = {(Number(editItem.qty) * editItem.fullBoxGrams / 1000).toFixed(2)} kg
                  </div>
                ) : null}
              </div>

              {/* Movement Type */}
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                  Delivery Type
                </label>
                <select
                  className={styles.select}
                  value={editItem.movement}
                  onChange={e => setEditItem({ ...editItem, movement: e.target.value as Move })}
                >
                  {MOVES.map(m => <option key={m.v} value={m.v}>{m.label}</option>)}
                </select>
              </div>

              {/* Received By */}
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                  Who Received It
                </label>
                <select
                  className={styles.select}
                  value={editItem.staff_member_id}
                  onChange={e => setEditItem({ ...editItem, staff_member_id: e.target.value })}
                >
                  <option value="">Select staff member…</option>
                  {staffList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>

              {/* Challan / Note */}
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                  Challan / PO Note (Optional)
                </label>
                <input
                  type="text"
                  className={styles.input}
                  value={editItem.po_reference}
                  onChange={e => setEditItem({ ...editItem, po_reference: e.target.value })}
                  placeholder="e.g. Challan #10492"
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '1.5rem' }}>
              <button
                type="button"
                onClick={() => setEditItem(null)}
                style={{
                  padding: '0.6rem 1.25rem',
                  borderRadius: '8px',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveEditedItem}
                disabled={savingEdit}
                style={{
                  padding: '0.6rem 1.5rem',
                  borderRadius: '8px',
                  background: 'var(--accent-primary)',
                  border: 'none',
                  color: '#fff',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {savingEdit ? 'Updating…' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`${styles.toast} ${styles[toast.type]}`}>{toast.message}</div>}
    </div>
  );
}
