'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { canEditStore, useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, addDays, displayDate, shortDate, formatDateTime, isLateNightShift } from '@/lib/dates';
import {
  BR_STATUS,
  BRReportRow,
  BRPeriodReportRow,
  OvernightBreak,
  boxesLabel,
  computeBRAllowance,
  computeBRItemStockValue,
  detectOvernightBreaks,
  grams,
  isRollCakeItem,
  repairLateNightBRCounts,
  signedGrams,
  toReportRows,
} from '@/lib/br';
import {
  BOX_TRANSFER_WASTAGE_GRAMS,
  BulkTub,
  computeSealedGrams,
  EMPTY_BOX_GRAMS,
  FULL_BOX_GRAMS,
  MAX_OPEN_BOX_GROSS_GRAMS,
} from '@/lib/icecream';
import {
  NonBulkLiveRow,
  NonBulkMovement,
  NonBulkStockItem,
  RistaSaleRow,
  STOCK_CATEGORY_META,
  STOCK_CATEGORY_ORDER,
  computeLiveNonBulkStock,
} from '@/lib/stock/br-nonbulk';
import styles from '../super-admin.module.css';

const fmtDate = (ymd: string) =>
  new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

type PeriodMode = '1d' | '7d' | '15d' | '30d' | 'custom';

type InventoryItem = {
  item_id: string;
  name: string;
  range_name: string;
  bulk_price: number;
  rate: number | null;
  full_box_grams: number | null;
  tare_grams: number;
  unopened_boxes: number;
  open_box_gross: number;
  net_grams: number;
  last_session: string;
  last_date: string;
  staff_name: string;
};

type CountRecord = {
  item_id: string;
  count_date: string;
  session: string;
  unopened_boxes: number;
  open_box_gross: number;
  grams: number;
  staff_member_id?: string | null;
  created_at: string;
  updated_at: string;
  staff_members?: { name: string } | null;
};

/**
 * Robust helper: Find the most accurate physical count representing the start of a period window.
 */
function findStartCount(counts: CountRecord[], targetFrom: string): CountRecord | null {
  // 1. Exact opening on targetFrom
  const op = counts.find(c => c.count_date === targetFrom && c.session === 'opening');
  if (op) return op;
  // 2. Closing on previous night (targetFrom - 1)
  const prevClosing = counts.find(c => c.count_date === addDays(targetFrom, -1) && c.session === 'closing');
  if (prevClosing) return prevClosing;
  // 3. Closing on targetFrom
  const cl = counts.find(c => c.count_date === targetFrom && c.session === 'closing');
  if (cl) return cl;
  // 4. Earliest available count on or after targetFrom
  const after = counts.filter(c => c.count_date >= targetFrom).sort((a, b) => a.count_date.localeCompare(b.count_date) || (a.session === 'opening' ? -1 : 1));
  if (after.length > 0) return after[0];
  // 5. Latest available count prior to targetFrom
  const before = counts.filter(c => c.count_date < targetFrom).sort((a, b) => b.count_date.localeCompare(a.count_date) || (b.session === 'closing' ? -1 : 1));
  if (before.length > 0) return before[0];
  return null;
}

/**
 * Robust helper: Find the most accurate physical count representing the end of a period window.
 */
function findEndCount(counts: CountRecord[], targetTo: string): CountRecord | null {
  // 1. Closing on targetTo
  const cl = counts.find(c => c.count_date === targetTo && c.session === 'closing');
  if (cl) return cl;
  // 2. Opening on targetTo (represents physical stock at end of targetTo - 1 / start of targetTo)
  const op = counts.find(c => c.count_date === targetTo && c.session === 'opening');
  if (op) return op;
  // 3. Latest count on or before targetTo (prefer closing over opening on the same date)
  const before = counts
    .filter(c => c.count_date <= targetTo)
    .sort((a, b) => b.count_date.localeCompare(a.count_date) || (b.session === 'closing' ? -1 : 1));
  if (before.length > 0) return before[0];
  return null;
}

/**
 * Fetch all flavour counts in a date range using pagination to avoid Supabase PostgREST's
 * default 1,000-row single-request cap on 15-day / 30-day views.
 */
async function fetchAllFlavourCounts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  storeId: string,
  fromDate: string,
  toDate: string
): Promise<CountRecord[]> {
  const pageSize = 1000;
  const all: CountRecord[] = [];
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const { data, error } = await supabase
      .from('br_flavour_counts')
      .select('item_id, count_date, session, unopened_boxes, open_box_gross, grams, staff_member_id, created_at, updated_at, staff_members(name)')
      .eq('store_id', storeId)
      .gte('count_date', fromDate)
      .lte('count_date', toDate)
      .order('count_date', { ascending: true })
      .order('session', { ascending: true })
      .order('item_id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error || !data || data.length === 0) break;
    all.push(...(data as unknown as CountRecord[]));
    if (data.length < pageSize) break;
  }
  return all;
}

/** Baskin Robbins: Daily shift & Multi-Day periodic reconciliation report + Current inventory on hand. */
export function BRReport() {
  const { supabase, store, profile } = useActiveStore();
  const activeShiftDate = istDate();
  const prevShiftDate = addDays(activeShiftDate, -1);
  const isLateNight = isLateNightShift();

  const [activeTab, setActiveTab] = useState<'reconciliation' | 'inventory'>('reconciliation');
  const [period, setPeriod] = useState<PeriodMode>('1d');
  const [date, setDate] = useState(activeShiftDate);
  const [customFrom, setCustomFrom] = useState(addDays(activeShiftDate, -6));
  const [customTo, setCustomTo] = useState(activeShiftDate);

  // Active range dates
  const activeFrom = period === '1d'
    ? date
    : period === '7d'
      ? addDays(date, -6)
      : period === '15d'
        ? addDays(date, -14)
        : period === '30d'
          ? addDays(date, -29)
          : customFrom;

  const activeTo = period === '1d' ? date : period === 'custom' ? customTo : date;

  // Single-day shift data
  const [rows, setRows] = useState<BRReportRow[]>([]);
  const [flavourAllowMap, setFlavourAllowMap] = useState<Record<string, number>>({});
  // Multi-day period data
  const [periodRows, setPeriodRows] = useState<BRPeriodReportRow[]>([]);
  const [periodMeta, setPeriodMeta] = useState<{
    totalDays: number;
    salesDaysCount: number;
    totalNetSales: number;
    totalReceivedGrams: number;
    totalReceivedBoxes: number;
    totalSoldGrams: number;
    totalWastedGrams: number;
    hasAnySales: boolean;
  }>({
    totalDays: 1,
    salesDaysCount: 0,
    totalNetSales: 0,
    totalReceivedGrams: 0,
    totalReceivedBoxes: 0,
    totalSoldGrams: 0,
    totalWastedGrams: 0,
    hasAnySales: false,
  });

  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [overnightBreaks, setOvernightBreaks] = useState<OvernightBreak[]>([]);
  const [showBreaksPanel, setShowBreaksPanel] = useState(true);
  const [dayTemps, setDayTemps] = useState<Array<{ item_id: string; flavour: string; side: 'left' | 'right' | null; openingTemp: number | null; closingTemp: number | null }>>([]);
  const [unmatched, setUnmatched] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [bulkTubs, setBulkTubs] = useState<BulkTub[]>([]);
  const [nonBulkStock, setNonBulkStock] = useState<NonBulkLiveRow[]>([]);
  const [invCategoryFilter, setInvCategoryFilter] = useState<string>('all');
  const [hideZeroNonBulk, setHideZeroNonBulk] = useState(false);
  const [editingNonBulkId, setEditingNonBulkId] = useState<string | null>(null);
  const [editNonBulkQty, setEditNonBulkQty] = useState<string>('');
  const [editNonBulkPrice, setEditNonBulkPrice] = useState<string>('');
  const [savingNonBulk, setSavingNonBulk] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [invSearch, setInvSearch] = useState('');

  const [countsForDate, setCountsForDate] = useState<Record<string, Record<'opening' | 'closing', { unopened_boxes: number; open_box_gross: number; staff_member_id: string | null }>>>({});
  const [periodStaffMap, setPeriodStaffMap] = useState<Record<string, { opening_staff_id: string | null; closing_staff_id: string | null }>>({});
  const [shiftMeta, setShiftMeta] = useState<{
    openingCount: number;
    openingTime: string | null;
    openingStaff: string | null;
    closingCount: number;
    closingTime: string | null;
    closingStaff: string | null;
    salesNet: number | null;
    salesTime: string | null;
    hasSummary: boolean;
    hasItems: boolean;
  }>({
    openingCount: 0,
    openingTime: null,
    openingStaff: null,
    closingCount: 0,
    closingTime: null,
    closingStaff: null,
    salesNet: null,
    salesTime: null,
    hasSummary: false,
    hasItems: false,
  });

  const [editModal, setEditModal] = useState<{
    item_id: string;
    flavour: string;
    count_date: string;
    session: 'opening' | 'closing';
    unopened_boxes: number;
    open_box_gross: number;
    staff_member_id: string | null;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [resetSessionModal, setResetSessionModal] = useState<{
    session: 'opening' | 'closing';
    count: number;
    checked: boolean;
    confirmText: string;
  } | null>(null);
  const [deletingSession, setDeletingSession] = useState(false);
  const isSuperAdmin = profile?.role === 'super_admin';
  const isResettableDate = period === '1d' && (date === activeShiftDate || date === prevShiftDate);
  const canEdit = canEditStore(profile, store?.id);

  type SalesLineDetail = {
    sales_key: string;
    item_name: string;
    variant: string;
    quantity: number;
    size_name: string | null;
    grams_each: number;
    grams: number;
  };
  const [salesLinesByItem, setSalesLinesByItem] = useState<Record<string, SalesLineDetail[]>>({});
  const [expandedSold, setExpandedSold] = useState<Record<string, boolean>>({});

  const toggleSoldExpand = (key: string) => {
    setExpandedSold(prev => ({ ...prev, [key]: !prev[key] }));
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const groupSalesLinesByItem = (linesData: any[] | null | undefined): Record<string, SalesLineDetail[]> => {
    const map: Record<string, SalesLineDetail[]> = {};
    (linesData || []).forEach(l => {
      if (!l.item_id) return;
      if (!map[l.item_id]) map[l.item_id] = [];
      map[l.item_id].push({
        sales_key: String(l.sales_key || `${l.item_name}-${l.variant || ''}`),
        item_name: String(l.item_name || ''),
        variant: String(l.variant || ''),
        quantity: Number(l.quantity) || 0,
        size_name: l.size_name ? String(l.size_name) : null,
        grams_each: Number(l.grams_each) || 0,
        grams: Number(l.grams) || 0,
      });
    });
    Object.values(map).forEach(arr => arr.sort((a, b) => b.grams - a.grams || b.quantity - a.quantity));
    return map;
  };

  const renderSoldCell = (itemId: string, soldGrams: number, expandKey: string) => {
    const details = salesLinesByItem[itemId] || [];
    if (details.length === 0) return grams(soldGrams);
    const isOpen = Boolean(expandedSold[expandKey]);
    return (
      <button
        type="button"
        onClick={() => toggleSoldExpand(expandKey)}
        title="Click to see POS items sold for this flavour"
        style={{
          background: isOpen ? 'rgba(255,255,255,0.08)' : 'transparent',
          border: '1px solid rgba(255,255,255,0.14)',
          borderRadius: 6,
          padding: '2px 7px',
          color: 'inherit',
          cursor: 'pointer',
          font: 'inherit',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
        }}
      >
        <span style={{ fontSize: '0.7rem', opacity: 0.75 }}>{isOpen ? '▾' : '▸'}</span>
        <span>{grams(soldGrams)}</span>
      </button>
    );
  };

  const renderSoldBreakdownRow = (itemId: string, expandKey: string, colSpan: number) => {
    if (!expandedSold[expandKey]) return null;
    const details = salesLinesByItem[itemId] || [];
    if (details.length === 0) return null;
    return (
      <tr key={`${expandKey}-breakdown`} style={{ background: 'rgba(255,255,255,0.025)' }}>
        <td colSpan={colSpan} style={{ padding: '0.6rem 1rem 0.75rem 1.75rem', borderTop: 'none' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
            POS Items Sold ({details.length} {details.length === 1 ? 'option' : 'options'})
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
            {details.map((d, idx) => (
              <div
                key={`${d.sales_key}-${idx}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  padding: '0.3rem 0.6rem',
                  borderRadius: 6,
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  fontSize: '0.78rem',
                }}
              >
                <span style={{ fontWeight: 500 }}>
                  {d.item_name}{d.variant ? ` (${d.variant})` : ''}
                </span>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>× {d.quantity}</span>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.72rem' }}>({grams(d.grams)})</span>
              </div>
            ))}
          </div>
        </td>
      </tr>
    );
  };

  // Read ?date=YYYY-MM-DD if navigated from All Stores
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const qDate = params.get('date');
      if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate)) {
        setDate(qDate);
        setPeriod('1d');
        setActiveTab('reconciliation');
      }
    }
  }, []);

  const openEditModal = (
    item_id: string,
    flavour: string,
    session: 'opening' | 'closing',
    targetDate = date,
    initialBoxes?: number,
    initialGross?: number,
    initialStaffId?: string | null
  ) => {
    if (!canEdit) return;
    const existing = countsForDate[item_id]?.[session];
    const unopened = initialBoxes !== undefined ? initialBoxes : (existing?.unopened_boxes || 0);
    const gross = initialGross !== undefined ? initialGross : (existing?.open_box_gross || 0);
    const staffId = initialStaffId !== undefined ? initialStaffId : (existing?.staff_member_id ?? null);
    setEditModal({
      item_id,
      flavour,
      count_date: targetDate,
      session,
      unopened_boxes: unopened,
      open_box_gross: gross,
      staff_member_id: staffId,
    });
  };

  const handleResetSession = async () => {
    if (!store || !resetSessionModal || !isSuperAdmin || !isResettableDate) return;
    if (!resetSessionModal.checked || resetSessionModal.confirmText.trim().toUpperCase() !== 'DELETE') return;
    setDeletingSession(true);
    try {
      const { error: delErr } = await supabase
        .from('br_flavour_counts')
        .delete()
        .eq('store_id', store.id)
        .eq('count_date', date)
        .eq('session', resetSessionModal.session);
      if (delErr) throw delErr;
      setResetSessionModal(null);
      await load();
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? err.message : 'Could not delete session counts.');
    } finally {
      setDeletingSession(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!store || !editModal || !canEdit) return;
    setSavingEdit(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const unopened = Number(editModal.unopened_boxes) || 0;
      const gross = Number(editModal.open_box_gross) || 0;
      const isRollCake = editModal.flavour.toLowerCase().includes('roll cake');
      const isIranian = editModal.flavour.toLowerCase().includes('iranian');
      const tareGrams = isRollCake ? 310 : EMPTY_BOX_GRAMS;
      const fullBoxGrams = isRollCake ? (isIranian ? 637 : 900) : FULL_BOX_GRAMS;
      const openNet = gross > 0 ? Math.max(0, gross - tareGrams) : 0;
      const sealedForItem = isRollCake
        ? unopened * fullBoxGrams
        : computeSealedGrams(unopened, bulkTubs.filter(t => t.item_id === editModal.item_id && t.status === 'sealed'), fullBoxGrams).sealedGrams;
      const computedGrams = sealedForItem + openNet;

      const { error } = await supabase.from('br_flavour_counts').upsert({
        store_id: store.id,
        item_id: editModal.item_id,
        count_date: editModal.count_date,
        session: editModal.session,
        unopened_boxes: unopened,
        sealed_grams: sealedForItem,
        open_box_gross: gross,
        grams: computedGrams,
        ...(editModal.staff_member_id ? { staff_member_id: editModal.staff_member_id } : {}),
        submitted_by_profile_id: user?.id,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'store_id,item_id,count_date,session' });

      if (error) throw error;
      setEditModal(null);
      await load();
    } catch (err) {
      console.error(err);
      alert('Could not save count correction.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveNonBulkEdit = async (itemId: string) => {
    const qty = Number(editNonBulkQty);
    const price = Number(editNonBulkPrice);
    if (isNaN(qty) || qty < 0) {
      alert('Quantity must be 0 or greater.');
      return;
    }
    if (isNaN(price) || price < 0) {
      alert('TJUK Price must be 0 or greater.');
      return;
    }
    setSavingNonBulk(true);
    try {
      const { error: updErr } = await supabase
        .from('br_nonbulk_stock')
        .update({
          quantity: qty,
          baseline_date: activeShiftDate,
          tjuk_price: price,
          updated_at: new Date().toISOString(),
        })
        .eq('id', itemId);
      if (updErr) throw updErr;
      setEditingNonBulkId(null);
      await load();
    } catch (err) {
      console.error(err);
      alert('Could not update stock item.');
    } finally {
      setSavingNonBulk(false);
    }
  };

  const load = useCallback(async () => {
    if (!store) return;
    setLoading(true);
    setError(null);

    try {
      await repairLateNightBRCounts(supabase, store.id);

      const [{ data: allTubRows }, { data: nonBulkRows }, { data: nonBulkMovRows }] = await Promise.all([
        supabase
          .from('br_bulk_tubs')
          .select('*')
          .eq('store_id', store.id)
          .order('received_date', { ascending: true })
          .limit(5000),
        supabase
          .from('br_nonbulk_stock')
          .select('*')
          .eq('store_id', store.id)
          .order('sort_order', { ascending: true })
          .order('item_name', { ascending: true }),
        supabase
          .from('br_nonbulk_movements')
          .select('id, store_id, nonbulk_item_id, entry_date, movement, quantity, po_reference, staff_member_id, created_at')
          .eq('store_id', store.id)
          .order('entry_date', { ascending: true })
          .limit(5000),
      ]);
      setBulkTubs((allTubRows || []) as unknown as BulkTub[]);

      const normalizedNonBulk: NonBulkStockItem[] = ((nonBulkRows || []) as unknown as NonBulkStockItem[]).map(r => ({
        ...r,
        pack_size: Number(r.pack_size) || 1,
        quantity: Number(r.quantity) || 0,
        baseline_date: r.baseline_date || '2026-12-06',
        tjuk_price: Number(r.tjuk_price) || 0,
      }));

      let nonBulkSalesRows: RistaSaleRow[] = [];
      if (normalizedNonBulk.length > 0) {
        const minBaseDate = normalizedNonBulk.reduce(
          (min, r) => (r.baseline_date < min ? r.baseline_date : min),
          normalizedNonBulk[0].baseline_date
        );
        const { data: salesSinceBaseline } = await supabase
          .from('daily_sales_items')
          .select('item_name, variant, category, quantity_sold, daily_sales_summary!inner(store_id, entry_date)')
          .eq('daily_sales_summary.store_id', store.id)
          .gt('daily_sales_summary.entry_date', minBaseDate)
          .limit(10000);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        nonBulkSalesRows = ((salesSinceBaseline || []) as any[]).map(row => ({
          entry_date: row.daily_sales_summary?.entry_date || '',
          item_name: row.item_name || '',
          variant: row.variant || '',
          category: row.category || '',
          quantity_sold: Number(row.quantity_sold) || 0,
        }));
      }

      setNonBulkStock(
        computeLiveNonBulkStock({
          items: normalizedNonBulk,
          movements: ((nonBulkMovRows || []) as unknown as NonBulkMovement[]),
          salesRows: nonBulkSalesRows,
        })
      );

      if (period === '1d') {
        // SINGLE DAY RECONCILIATION
        const [
          { data: reportData, error: e },
          { data: lines },
          { data: flvRows },
          { data: recentCounts },
          { data: dateCounts },
          { data: prevClosingCounts },
          { data: dayDeliveries },
          { data: salesSummary },
        ] = await Promise.all([
          supabase.rpc('br_daily_report', { p_store_id: store.id, p_date: date }),
          supabase.rpc('br_sales_lines', { p_store_id: store.id, p_from: date, p_to: date }),
          supabase.from('items')
            .select('id, name, allowance_percent, tasting_allowance_grams, tare_grams, full_box_grams, rate, cabinet_side, item_categories!inner(brand_id, is_flavour, name, sort_order, bulk_price)')
            .eq('is_active', true)
            .eq('item_categories.brand_id', store.brand_id)
            .eq('item_categories.is_flavour', true)
            .order('name'),
          supabase.from('br_flavour_counts')
            .select('item_id, count_date, session, unopened_boxes, open_box_gross, grams, staff_member_id, created_at, updated_at, staff_members(name)')
            .eq('store_id', store.id)
            .order('count_date', { ascending: false })
            .order('session', { ascending: true })
            .limit(2000),
          supabase.from('br_flavour_counts')
            .select('item_id, count_date, session, unopened_boxes, open_box_gross, grams, temperature_c, staff_member_id, created_at, updated_at, staff_members(name)')
            .eq('store_id', store.id)
            .eq('count_date', date),
          supabase.from('br_flavour_counts')
            .select('item_id, count_date, session, unopened_boxes, open_box_gross, grams')
            .eq('store_id', store.id)
            .eq('count_date', addDays(date, -1))
            .eq('session', 'closing'),
          supabase.from('purchase_orders')
            .select('item_id, quantity, boxes, movement, entry_date')
            .eq('store_id', store.id)
            .eq('entry_date', date),
          supabase.from('daily_sales_summary')
            .select('net_sales, has_summary, has_items, created_at')
            .eq('store_id', store.id)
            .eq('entry_date', date)
            .maybeSingle(),
        ]);

        const allowMap: Record<string, number> = {};
        const flvNameMap: Record<string, string> = {};
        const flvSideMap: Record<string, 'left' | 'right' | null> = {};
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (flvRows || []).forEach((f: any) => {
          const p = f.allowance_percent !== null && f.allowance_percent !== undefined
            ? Number(f.allowance_percent)
            : (Number(f.tasting_allowance_grams) > 0 ? Number(f.tasting_allowance_grams) : 5);
          allowMap[f.id] = p;
          flvNameMap[f.id] = f.name;
          flvSideMap[f.id] = f.cabinet_side ?? null;
        });
        setFlavourAllowMap(allowMap);

        const tempByItem: Record<string, { openingTemp: number | null; closingTemp: number | null }> = {};
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (dateCounts || []).forEach((c: any) => {
          if (c.temperature_c === null || c.temperature_c === undefined) return;
          if (!tempByItem[c.item_id]) tempByItem[c.item_id] = { openingTemp: null, closingTemp: null };
          if (c.session === 'opening') tempByItem[c.item_id].openingTemp = Number(c.temperature_c);
          if (c.session === 'closing') tempByItem[c.item_id].closingTemp = Number(c.temperature_c);
        });
        setDayTemps(
          Object.entries(tempByItem)
            .map(([item_id, t]) => ({
              item_id,
              flavour: flvNameMap[item_id] || 'Unknown',
              side: flvSideMap[item_id] ?? null,
              openingTemp: t.openingTemp,
              closingTemp: t.closingTemp,
            }))
            .sort((a, b) => (a.side || 'z').localeCompare(b.side || 'z') || a.flavour.localeCompare(b.flavour))
        );

        setOvernightBreaks(
          detectOvernightBreaks({
            counts: [...(prevClosingCounts || []), ...(dateCounts || [])],
            deliveries: dayDeliveries || [],
            flavourNames: flvNameMap,
            fromDate: date,
            toDate: date,
          })
        );

        setError(e ? e.message : null);
        setRows(e ? [] : toReportRows(reportData));
        setUnmatched(((lines || []) as { matched_by: string }[]).filter(l => l.matched_by === 'none' || l.matched_by === 'no_flavour').length);
        setSalesLinesByItem(groupSalesLinesByItem(lines));

        const countsMap: Record<string, Record<'opening' | 'closing', { unopened_boxes: number; open_box_gross: number; staff_member_id: string | null }>> = {};
        let openCount = 0;
        let closeCount = 0;
        let latestOpenIso: string | null = null;
        let latestCloseIso: string | null = null;
        let openStaff: string | null = null;
        let closeStaff: string | null = null;

        (dateCounts || []).forEach(c => {
          if (!countsMap[c.item_id]) {
            countsMap[c.item_id] = {
              opening: { unopened_boxes: 0, open_box_gross: 0, staff_member_id: null },
              closing: { unopened_boxes: 0, open_box_gross: 0, staff_member_id: null },
            };
          }
          const ses = c.session as 'opening' | 'closing';
          countsMap[c.item_id][ses] = {
            unopened_boxes: Number(c.unopened_boxes) || 0,
            open_box_gross: Number(c.open_box_gross) || 0,
            staff_member_id: c.staff_member_id ?? null,
          };
          const t = c.updated_at || c.created_at;
          const staffName = (c as unknown as { staff_members?: { name: string } }).staff_members?.name || null;
          if (ses === 'opening') {
            openCount += 1;
            if (t && (!latestOpenIso || t > latestOpenIso)) latestOpenIso = t;
            if (staffName && !openStaff) openStaff = staffName;
          } else if (ses === 'closing') {
            closeCount += 1;
            if (t && (!latestCloseIso || t > latestCloseIso)) latestCloseIso = t;
            if (staffName && !closeStaff) closeStaff = staffName;
          }
        });
        setCountsForDate(countsMap);

        setShiftMeta({
          openingCount: openCount,
          openingTime: latestOpenIso ? formatDateTime(latestOpenIso) : null,
          openingStaff: openStaff,
          closingCount: closeCount,
          closingTime: latestCloseIso ? formatDateTime(latestCloseIso) : null,
          closingStaff: closeStaff,
          salesNet: salesSummary && salesSummary.has_summary !== false ? Number(salesSummary.net_sales) : null,
          salesTime: salesSummary?.created_at ? formatDateTime(salesSummary.created_at) : null,
          hasSummary: Boolean(salesSummary && salesSummary.has_summary !== false),
          hasItems: Boolean(salesSummary?.has_items),
        });

        // Build live freezer inventory
        const latestByItem: Record<string, {
          count_date: string; session: string; unopened_boxes: number; open_box_gross: number; grams: number; staff_name: string;
        }> = {};

        (recentCounts || []).forEach(c => {
          if (!latestByItem[c.item_id]) {
            latestByItem[c.item_id] = {
              count_date: c.count_date,
              session: c.session,
              unopened_boxes: Number(c.unopened_boxes) || 0,
              open_box_gross: Number(c.open_box_gross) || 0,
              grams: Number(c.grams) || 0,
              staff_name: (c as unknown as { staff_members?: { name: string } }).staff_members?.name || '',
            };
          }
        });

        const invList: InventoryItem[] = ((flvRows || []) as unknown as {
          id: string; name: string; rate?: number | null; full_box_grams?: number | null; tare_grams?: number | null;
          item_categories: { name: string; sort_order: number; bulk_price?: number | null };
        }[])
          .map(f => {
            const c = latestByItem[f.id];
            return {
              item_id: f.id,
              name: f.name,
              range_name: f.item_categories?.name || 'Ice Cream',
              bulk_price: Number(f.item_categories?.bulk_price) || 0,
              rate: f.rate === null || f.rate === undefined ? null : Number(f.rate),
              full_box_grams: f.full_box_grams === null || f.full_box_grams === undefined ? null : Number(f.full_box_grams),
              tare_grams: Number(f.tare_grams) || EMPTY_BOX_GRAMS,
              unopened_boxes: c?.unopened_boxes ?? 0,
              open_box_gross: c?.open_box_gross ?? 0,
              net_grams: c?.grams ?? 0,
              last_session: c?.session ?? 'none',
              last_date: c?.count_date ?? '',
              staff_name: c?.staff_name ?? '',
            };
          })
          .sort((a, b) => b.net_grams - a.net_grams || a.name.localeCompare(b.name));

        setInventory(invList);
      } else {
        // MULTI-DAY PERIOD RECONCILIATION (7d, 15d, 30d, custom)
        const [
          counts,
          { data: salesSummaries },
          { data: deliveries },
          { data: wastages },
          { data: flvRows },
          { data: recentCounts },
        ] = await Promise.all([
          fetchAllFlavourCounts(supabase, store.id, addDays(activeFrom, -3), activeTo),
          supabase.from('daily_sales_summary')
            .select('entry_date, net_sales, has_summary, has_items, created_at')
            .eq('store_id', store.id)
            .gte('entry_date', activeFrom)
            .lte('entry_date', activeTo),
          supabase.from('purchase_orders')
            .select('item_id, quantity, boxes, movement, entry_date')
            .eq('store_id', store.id)
            .gte('entry_date', activeFrom)
            .lte('entry_date', activeTo)
            .limit(2000),
          supabase.from('daily_wastage_log')
            .select('item_id, quantity_wasted, entry_date')
            .eq('store_id', store.id)
            .gte('entry_date', activeFrom)
            .lte('entry_date', activeTo)
            .limit(2000),
          supabase.from('items')
            .select('id, name, code, allowance_percent, tasting_allowance_grams, tare_grams, full_box_grams, rate, item_categories!inner(brand_id, is_flavour, name, sort_order, bulk_price)')
            .eq('is_active', true)
            .eq('item_categories.brand_id', store.brand_id)
            .eq('item_categories.is_flavour', true)
            .order('name'),
          supabase.from('br_flavour_counts')
            .select('item_id, count_date, session, unopened_boxes, open_box_gross, grams, created_at, updated_at, staff_members(name)')
            .eq('store_id', store.id)
            .order('count_date', { ascending: false })
            .order('session', { ascending: true })
            .limit(2000),
        ]);

        // Bound POS sales to the actual counted date window:
        // - If activeFrom is before the store's earliest physical count, start from the earliest count date.
        // - If activeTo has no closing counts yet (only opening counts), completed shift sales end on activeTo - 1.
        const hasCountOnOrBeforeStart = counts.some(c => c.count_date <= activeFrom);
        const earliestCountDate = counts.length > 0 ? counts[0].count_date : activeFrom;
        const effectiveSalesFrom = hasCountOnOrBeforeStart ? activeFrom : (earliestCountDate > activeFrom ? earliestCountDate : activeFrom);

        const hasClosingOnEnd = counts.some(c => c.count_date === activeTo && c.session === 'closing');
        const effectiveSalesTo = hasClosingOnEnd || activeTo <= effectiveSalesFrom ? activeTo : addDays(activeTo, -1);

        const [{ data: lines, error: linesErr }, { data: dailySalesRows, error: dailySalesErr }] = await Promise.all([
          supabase.rpc('br_sales_lines', {
            p_store_id: store.id,
            p_from: effectiveSalesFrom,
            p_to: effectiveSalesTo,
          }),
          supabase.rpc('br_sales_daily_flavour', {
            p_store_id: store.id,
            p_from: effectiveSalesFrom,
            p_to: effectiveSalesTo,
          }),
        ]);

        if (linesErr) setError(linesErr.message);

        const salesLinesList = (lines || []) as unknown as Array<{ item_id: string | null; grams: number; matched_by: string }>;
        const dailyFlavourList = !dailySalesErr && Array.isArray(dailySalesRows)
          ? (dailySalesRows as unknown as Array<{ entry_date: string; item_id: string; grams: number }>)
          : null;
        setUnmatched(salesLinesList.filter(l => l.matched_by === 'none' || l.matched_by === 'no_flavour').length);
        setSalesLinesByItem(groupSalesLinesByItem(lines));

        const numDays = Math.max(1, Math.round((new Date(effectiveSalesTo + 'T00:00:00Z').getTime() - new Date(effectiveSalesFrom + 'T00:00:00Z').getTime()) / 86400000) + 1);

        const summaries = (salesSummaries || []).filter(s => s.entry_date >= effectiveSalesFrom && s.entry_date <= effectiveSalesTo);
        const salesDaysCount = summaries.filter(s => s.has_items || (s.has_summary !== false && Number(s.net_sales) > 0)).length;
        const totalNetSales = summaries.filter(s => s.has_summary !== false).reduce((t, s) => t + (Number(s.net_sales) || 0), 0);
        const hasAnySales = summaries.some(s => s.has_items);

        type FlvItem = {
          id: string;
          name: string;
          code: string | null;
          tasting_allowance_grams?: number;
          allowance_percent?: number | null;
          tare_grams?: number | null;
          full_box_grams?: number | null;
          rate?: number | null;
          item_categories: { name: string; sort_order: number; bulk_price?: number | null };
        };

        const flvItems = (flvRows || []) as unknown as FlvItem[];
        const periodFlvNameMap: Record<string, string> = {};
        flvItems.forEach(f => { periodFlvNameMap[f.id] = f.name; });

        setOvernightBreaks(
          detectOvernightBreaks({
            counts,
            deliveries: deliveries || [],
            flavourNames: periodFlvNameMap,
            fromDate: activeFrom,
            toDate: activeTo,
          })
        );

        let totReceivedGrams = 0;
        let totReceivedBoxes = 0;
        let totSoldGrams = 0;
        let totWastedGrams = 0;
        const staffByFlavour: Record<string, { opening_staff_id: string | null; closing_staff_id: string | null }> = {};

        const calculatedPeriodRows: BRPeriodReportRow[] = flvItems.map(f => {
          const itemCounts = counts.filter(c => c.item_id === f.id);
          const rawStartC = findStartCount(itemCounts, activeFrom);
          const rawEndC = findEndCount(itemCounts, activeTo);

          // Determine the exact completed business-day window [effFrom, effTo] bounded by startC and endC:
          // - An 'opening' count on day D is weighed BEFORE day D's deliveries/sales.
          // - A 'closing' count on day D is weighed AFTER day D's deliveries/sales.
          const effFrom = rawStartC
            ? (rawStartC.session === 'opening' ? rawStartC.count_date : addDays(rawStartC.count_date, 1))
            : activeFrom;
          const effTo = rawEndC
            ? (rawEndC.session === 'opening' ? addDays(rawEndC.count_date, -1) : rawEndC.count_date)
            : activeTo;

          const hasCompletedWindow = Boolean(rawStartC && rawEndC && effFrom <= effTo);
          const startC = rawStartC;
          const endC = hasCompletedWindow ? rawEndC : null;
          staffByFlavour[f.id] = {
            opening_staff_id: startC?.staff_member_id ?? null,
            closing_staff_id: endC?.staff_member_id ?? null,
          };

          const delivs = (deliveries || []).filter(d =>
            d.item_id === f.id &&
            (hasCompletedWindow
              ? (d.entry_date >= effFrom && d.entry_date <= effTo)
              : (d.entry_date >= activeFrom && d.entry_date <= activeTo))
          );
          const receivedGrams = delivs.reduce((sum, d) => sum + (d.movement === 'transfer_out' ? -Number(d.quantity || 0) : Number(d.quantity || 0)), 0);
          const receivedBoxes = delivs.reduce((sum, d) => sum + (d.movement === 'transfer_out' ? -Number(d.boxes || 0) : Number(d.boxes || 0)), 0);

          const wasts = (wastages || []).filter(w =>
            w.item_id === f.id &&
            (hasCompletedWindow
              ? (w.entry_date >= effFrom && w.entry_date <= effTo)
              : (w.entry_date >= activeFrom && w.entry_date <= activeTo))
          );
          const wastedGrams = wasts.reduce((sum, w) => sum + Number(w.quantity_wasted || 0), 0);

          const soldGrams = !hasCompletedWindow
            ? 0
            : dailyFlavourList !== null
              ? dailyFlavourList
                  .filter(d => d.item_id === f.id && d.entry_date >= effFrom && d.entry_date <= effTo)
                  .reduce((sum, d) => sum + Number(d.grams || 0), 0)
              : salesLinesList.filter(l => l.item_id === f.id).reduce((sum, l) => sum + Number(l.grams || 0), 0);

          totReceivedGrams += receivedGrams;
          totReceivedBoxes += receivedBoxes;
          totSoldGrams += soldGrams;
          totWastedGrams += wastedGrams;

          const startGrams = startC ? Number(startC.grams) : null;
          const endGrams = endC ? Number(endC.grams) : null;
          const isCounted = startGrams !== null && endGrams !== null;

          const used = isCounted ? startGrams + receivedGrams - endGrams : null;
          const expected = startGrams !== null ? startGrams + receivedGrams - soldGrams - wastedGrams : null;
          const gap = used !== null ? used - soldGrams - wastedGrams : null;

          const isRollCake = isRollCakeItem(f.name, f.item_categories?.name);
          const effectivePct = f.allowance_percent !== null && f.allowance_percent !== undefined
            ? Number(f.allowance_percent)
            : (Number(f.tasting_allowance_grams) > 0 ? Number(f.tasting_allowance_grams) : 5);
          const windowDays = hasCompletedWindow
            ? Math.max(1, Math.round((new Date(effTo + 'T00:00:00Z').getTime() - new Date(effFrom + 'T00:00:00Z').getTime()) / 86400000) + 1)
            : numDays;
          const tubsOpenedInWindow = ((allTubRows || []) as unknown as BulkTub[]).filter(
            t => t.item_id === f.id && t.opened_date && t.opened_date >= effFrom && t.opened_date <= effTo
          ).length;
          const allowance = computeBRAllowance({
            soldGrams,
            allowancePercent: f.allowance_percent,
            tastingAllowanceGrams: f.tasting_allowance_grams,
            isRollCake,
            days: windowDays,
          }) + (isRollCake ? 0 : tubsOpenedInWindow * BOX_TRANSFER_WASTAGE_GRAMS);
          const netShortage = (gap ?? 0) - allowance;
          const isOver = isCounted && hasAnySales && netShortage > 0;
          const shortageGrams = isOver ? netShortage : 0;

          const hasAnyActivity = (startGrams !== null && startGrams > 0) || (endGrams !== null && endGrams > 0) || receivedGrams > 0 || soldGrams > 0 || wastedGrams > 0;
          const isNeverCountedBeforePeriod = itemCounts.every(c => c.count_date > activeTo);

          const status: BRPeriodReportRow['status'] = (!hasAnyActivity && isNeverCountedBeforePeriod)
            ? 'NOT_INTRODUCED'
            : !isCounted
              ? 'NOT_COUNTED'
              : !hasAnySales
                ? 'NO_SALES'
                : isOver
                  ? 'OVER'
                  : (gap ?? 0) < -allowance - 50
                    ? 'CHECK'
                    : 'OK';

          return {
            item_id: f.id,
            code: f.code,
            flavour: f.name,
            range_name: f.item_categories?.name || 'Ice Cream',
            bulk_price: Number(f.item_categories?.bulk_price) || 0,
            is_gelato: /gelato/i.test(f.item_categories?.name || ''),
            opening: startGrams,
            opening_date: startC?.count_date ?? null,
            opening_session: startC?.session ?? null,
            opening_unopened_boxes: startC ? Number(startC.unopened_boxes) || 0 : 0,
            opening_open_box_gross: startC ? Number(startC.open_box_gross) || 0 : 0,
            received: receivedGrams,
            received_boxes: receivedBoxes,
            closing: endGrams,
            closing_date: endC?.count_date ?? null,
            closing_session: endC?.session ?? null,
            closing_unopened_boxes: endC ? Number(endC.unopened_boxes) || 0 : 0,
            closing_open_box_gross: endC ? Number(endC.open_box_gross) || 0 : 0,
            used,
            sold: soldGrams,
            wasted: wastedGrams,
            expected_closing: expected,
            gap,
            allowance,
            allowancePercent: effectivePct,
            gapPercent: soldGrams > 0 && gap !== null ? Math.round((gap / soldGrams) * 1000) / 10 : null,
            shortageGrams,
            status,
          };
        });

        setPeriodRows(calculatedPeriodRows);
        setPeriodStaffMap(staffByFlavour);
        setPeriodMeta({
          totalDays: numDays,
          salesDaysCount,
          totalNetSales,
          totalReceivedGrams: totReceivedGrams,
          totalReceivedBoxes: totReceivedBoxes,
          totalSoldGrams: totSoldGrams,
          totalWastedGrams: totWastedGrams,
          hasAnySales,
        });

        // Live inventory
        const latestByItem: Record<string, {
          count_date: string; session: string; unopened_boxes: number; open_box_gross: number; grams: number; staff_name: string;
        }> = {};

        (recentCounts || []).forEach(c => {
          if (!latestByItem[c.item_id]) {
            latestByItem[c.item_id] = {
              count_date: c.count_date,
              session: c.session,
              unopened_boxes: Number(c.unopened_boxes) || 0,
              open_box_gross: Number(c.open_box_gross) || 0,
              grams: Number(c.grams) || 0,
              staff_name: (c as unknown as { staff_members?: { name: string } }).staff_members?.name || '',
            };
          }
        });

        const invList: InventoryItem[] = flvItems
          .map(f => {
            const c = latestByItem[f.id];
            return {
              item_id: f.id,
              name: f.name,
              range_name: f.item_categories?.name || 'Ice Cream',
              bulk_price: Number(f.item_categories?.bulk_price) || 0,
              rate: f.rate === null || f.rate === undefined ? null : Number(f.rate),
              full_box_grams: f.full_box_grams === null || f.full_box_grams === undefined ? null : Number(f.full_box_grams),
              tare_grams: Number(f.tare_grams) || EMPTY_BOX_GRAMS,
              unopened_boxes: c?.unopened_boxes ?? 0,
              open_box_gross: c?.open_box_gross ?? 0,
              net_grams: c?.grams ?? 0,
              last_session: c?.session ?? 'none',
              last_date: c?.count_date ?? '',
              staff_name: c?.staff_name ?? '',
            };
          })
          .sort((a, b) => b.net_grams - a.net_grams || a.name.localeCompare(b.name));

        setInventory(invList);
      }
    } catch (err) {
      console.error(err);
      setError('Could not load data: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  }, [supabase, store, period, date, activeFrom, activeTo]);

  useEffect(() => { load(); }, [load]);

  // Fetch staff_member_id for multi-day counts as well (findAllFlavourCounts already selects staff_members(name); add staff_member_id to select below)
  // Calculations for Single Day
  const noSales1d = !shiftMeta.hasItems || rows.some(r => r.status === 'NO_SALES');
  const rowsWithCalc = rows.map(r => {
    const pct = flavourAllowMap[r.item_id] ?? r.allowancePercent ?? 5;
    const isRollCake = isRollCakeItem(r.flavour, r.range_name);
    const tubsOpenedToday = isRollCake
      ? 0
      : bulkTubs.filter(t => t.item_id === r.item_id && t.opened_date === date).length;
    const allow = computeBRAllowance({
      soldGrams: r.sold || 0,
      allowancePercent: pct,
      isRollCake,
      days: 1,
    }) + tubsOpenedToday * BOX_TRANSFER_WASTAGE_GRAMS;
    const gap = r.gap ?? 0;
    const isCounted = r.opening !== null && r.closing !== null;
    const netShortage = gap - allow;
    const isOver = isCounted && !noSales1d && netShortage > 0;
    const shortageGrams = isOver ? netShortage : 0;
    return {
      ...r,
      allowancePercent: pct,
      calculatedAllowance: allow,
      shortageGrams,
      computedStatus: (!isCounted
        ? 'NOT_COUNTED'
        : noSales1d
          ? 'NO_SALES'
          : isOver
            ? 'OVER'
            : gap < -allow - 50
              ? 'CHECK'
              : 'OK') as BRReportRow['status'],
    };
  });

  const over1d = rowsWithCalc.filter(r => r.shortageGrams > 0);
  const totalShortageGrams1d = over1d.reduce((t, r) => t + r.shortageGrams, 0);
  const totalAllowanceGrams1d = rowsWithCalc.reduce((t, r) => t + r.calculatedAllowance, 0);

  const breaksByItem: Record<string, OvernightBreak[]> = {};
  overnightBreaks.forEach(b => {
    if (!breaksByItem[b.item_id]) breaksByItem[b.item_id] = [];
    breaksByItem[b.item_id].push(b);
  });
  const phantomBulkBreaks = overnightBreaks.filter(b => b.type === 'PHANTOM_BULK');
  const overnightGainBreaks = overnightBreaks.filter(b => b.type === 'OVERNIGHT_GAIN');
  const overnightDropBreaks = overnightBreaks.filter(b => b.type === 'OVERNIGHT_DROP');

  const shown1d = rowsWithCalc.filter(r => {
    const hasBreak = Boolean(breaksByItem[r.item_id]?.length);
    if (onlyProblems && !(r.computedStatus === 'OVER' || r.computedStatus === 'CHECK' || hasBreak || (r.overnight_change ?? 0) < -50 || (r.overnight_change ?? 0) > 50)) return false;
    if (searchQuery.trim() && !r.flavour.toLowerCase().includes(searchQuery.toLowerCase()) && !r.range_name.toLowerCase().includes(searchQuery.toLowerCase())) return false;
    return true;
  });
  const totalSold1d = rows.reduce((t, r) => t + r.sold, 0);

  // Calculations for Multi-Day Period
  const overPeriod = periodRows.filter(r => r.shortageGrams > 0);
  const totalShortageGramsPeriod = overPeriod.reduce((t, r) => t + r.shortageGrams, 0);
  const totalAllowanceGramsPeriod = periodRows.reduce((t, r) => t + r.allowance, 0);

  const shownPeriod = periodRows.filter(r => {
    const hasBreak = Boolean(breaksByItem[r.item_id]?.length);
    if (onlyProblems && !(r.status === 'OVER' || r.status === 'CHECK' || hasBreak)) return false;
    if (searchQuery.trim() && !r.flavour.toLowerCase().includes(searchQuery.toLowerCase()) && !r.range_name.toLowerCase().includes(searchQuery.toLowerCase())) return false;
    return true;
  });

  // Current inventory totals
  const totalBoxes = inventory.reduce((t, i) => t + i.unopened_boxes, 0);
  const totalInventoryGrams = inventory.reduce((t, i) => t + i.net_grams, 0);
  const flavoursWithStock = inventory.filter(i => i.net_grams > 0).length;

  const filteredInventory = inventory.filter(i =>
    !invSearch.trim() || i.name.toLowerCase().includes(invSearch.toLowerCase()) || i.range_name.toLowerCase().includes(invSearch.toLowerCase())
  );

  return (
    <div>
      <div className={styles.header} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 className={styles.title}>🍨 Ice Cream Stock Report — {store?.name}</h1>
          <p className={styles.subtitle}>
            Actual weighed bulks (auto-deducts {EMPTY_BOX_GRAMS} g empty box; +{BOX_TRANSFER_WASTAGE_GRAMS} g allowance buffer per bulk opened for wall-scrape loss).
            {(() => {
              const rcvdTubs = bulkTubs.filter(t => t.source !== 'audit_baseline' && t.received_date >= activeFrom && t.received_date <= activeTo);
              const fillDiff = rcvdTubs.reduce((s, t) => s + Number(t.fill_variance_grams || 0), 0);
              const openedTubs = bulkTubs.filter(t => t.opened_date && t.opened_date >= activeFrom && t.opened_date <= activeTo);
              if (!rcvdTubs.length && !openedTubs.length) return null;
              return (
                <span style={{ display: 'block', marginTop: '0.25rem', fontSize: '0.82rem' }}>
                  {rcvdTubs.length > 0 && (
                    <span style={{ color: fillDiff >= 0 ? '#69f0ae' : '#ff8a80', marginRight: '0.9rem', fontWeight: 600 }}>
                      📦 Warehouse Fill ({rcvdTubs.length} weighed bulk{rcvdTubs.length > 1 ? 's' : ''}): {fillDiff >= 0 ? '+' : ''}{Math.round(fillDiff)} g vs std
                    </span>
                  )}
                  {openedTubs.length > 0 && (
                    <span style={{ color: '#fcd34d', fontWeight: 600 }}>
                      🍨 Bulks Opened: {openedTubs.length} (+{openedTubs.length * BOX_TRANSFER_WASTAGE_GRAMS} g wall-scrape allowance buffer)
                    </span>
                  )}
                </span>
              );
            })()}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {isSuperAdmin && isResettableDate && shiftMeta.openingCount > 0 && (
            <button
              type="button"
              onClick={() => setResetSessionModal({ session: 'opening', count: shiftMeta.openingCount, checked: false, confirmText: '' })}
              style={{
                padding: '0.5rem 0.85rem', borderRadius: '8px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600,
                background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5',
              }}
            >
              🗑️ Reset Opening ({shiftMeta.openingCount})
            </button>
          )}
          {isSuperAdmin && isResettableDate && shiftMeta.closingCount > 0 && (
            <button
              type="button"
              onClick={() => setResetSessionModal({ session: 'closing', count: shiftMeta.closingCount, checked: false, confirmText: '' })}
              style={{
                padding: '0.5rem 0.85rem', borderRadius: '8px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600,
                background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5',
              }}
            >
              🗑️ Reset Closing ({shiftMeta.closingCount})
            </button>
          )}
          <Link href={`/store/eod-report?date=${date}`} className={styles.secondaryButton} style={{ textDecoration: 'none' }}>
            🖨️ Full Day Summary ({shortDate(date)})
          </Link>
        </div>
      </div>

      {/* Main Navigation Tabs */}
      <div className={styles.tabBar}>
        <button
          className={activeTab === 'reconciliation' ? styles.primaryButton : styles.secondaryButton}
          style={{ padding: '0.65rem 1.25rem', fontSize: '0.95rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.5rem' }}
          onClick={() => setActiveTab('reconciliation')}
        >
          📊 Reconciliation (Daily &amp; Period Audit)
        </button>
        <button
          className={activeTab === 'inventory' ? styles.primaryButton : styles.secondaryButton}
          style={{ padding: '0.65rem 1.25rem', fontSize: '0.95rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.5rem' }}
          onClick={() => setActiveTab('inventory')}
        >
          📦 Live Store Inventory ({flavoursWithStock + nonBulkStock.filter(n => n.live_qty > 0).length} in stock)
        </button>
      </div>

      {/* TAB 1: RECONCILIATION */}
      {activeTab === 'reconciliation' && (
        <>
          {/* Period Selector & Navigation Card */}
          <div className={styles.card} style={{ marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Reconciliation Analysis Window
                </div>
                <div style={{ fontSize: '1.2rem', fontWeight: 700, marginTop: '0.2rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {period === '1d' ? (
                    <>
                      <span>📅 Shift: {displayDate(date)}</span>
                      {date === activeShiftDate && isLateNight && (
                        <span style={{ fontSize: '0.76rem', fontWeight: 600, padding: '0.2rem 0.55rem', borderRadius: '6px', background: 'rgba(255,214,0,0.12)', color: 'var(--warning)', border: '1px solid rgba(255,214,0,0.3)' }}>
                          🌙 Post-midnight closing active
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span>🗓️ Period: {shortDate(activeFrom)} – {shortDate(activeTo)}</span>
                      <span style={{ fontSize: '0.8rem', padding: '0.15rem 0.5rem', borderRadius: '6px', background: 'rgba(255,107,53,0.15)', color: 'var(--accent-primary)', fontWeight: 700 }}>
                        {periodMeta.totalDays} Days
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* 1-Tap Period Filter Pills */}
              <div className={styles.periodPills}>
                <button
                  type="button"
                  className={`${styles.periodPill} ${period === '1d' ? styles.periodPillActive : ''}`}
                  onClick={() => setPeriod('1d')}
                >
                  📅 1 Day (Shift)
                </button>
                <button
                  type="button"
                  className={`${styles.periodPill} ${period === '7d' ? styles.periodPillActive : ''}`}
                  onClick={() => setPeriod('7d')}
                >
                  ⚡ Last 7 Days
                </button>
                <button
                  type="button"
                  className={`${styles.periodPill} ${period === '15d' ? styles.periodPillActive : ''}`}
                  onClick={() => setPeriod('15d')}
                >
                  📊 15 Days
                </button>
                <button
                  type="button"
                  className={`${styles.periodPill} ${period === '30d' ? styles.periodPillActive : ''}`}
                  onClick={() => setPeriod('30d')}
                >
                  🗓️ 30 Days (Month)
                </button>
                <button
                  type="button"
                  className={`${styles.periodPill} ${period === 'custom' ? styles.periodPillActive : ''}`}
                  onClick={() => setPeriod('custom')}
                >
                  ⚙️ Custom
                </button>
              </div>
            </div>

            {/* Sub-controls depending on period mode */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', paddingTop: '0.5rem', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
              {period === '1d' ? (
                <div className={styles.reconciliationControls}>
                  <button
                    type="button"
                    className={date === prevShiftDate ? styles.primaryButton : styles.secondaryButton}
                    onClick={() => setDate(prevShiftDate)}
                  >
                    ⏮️ Yesterday ({shortDate(prevShiftDate)})
                  </button>
                  <button
                    type="button"
                    className={date === activeShiftDate ? styles.primaryButton : styles.secondaryButton}
                    onClick={() => setDate(activeShiftDate)}
                  >
                    📅 Active Shift ({shortDate(activeShiftDate)})
                  </button>
                  <button className={styles.secondaryButton} onClick={() => setDate(d => addDays(d, -1))} title="Previous day">‹</button>
                  <input type="date" className={styles.searchInput} value={date} max={activeShiftDate} onChange={e => e.target.value && setDate(e.target.value)} />
                  <button className={styles.secondaryButton} onClick={() => setDate(d => addDays(d, 1))} disabled={date >= activeShiftDate} title="Next day">›</button>
                </div>
              ) : period === 'custom' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>From:</label>
                  <input type="date" className={styles.searchInput} value={customFrom} max={customTo} onChange={e => e.target.value && setCustomFrom(e.target.value)} />
                  <label style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>To:</label>
                  <input type="date" className={styles.searchInput} value={customTo} max={activeShiftDate} onChange={e => e.target.value && setCustomTo(e.target.value)} />
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Ending on:</span>
                  <button
                    type="button"
                    className={date === prevShiftDate ? styles.primaryButton : styles.secondaryButton}
                    style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem' }}
                    onClick={() => setDate(prevShiftDate)}
                  >
                    ⏮️ Yesterday
                  </button>
                  <button
                    type="button"
                    className={date === activeShiftDate ? styles.primaryButton : styles.secondaryButton}
                    style={{ fontSize: '0.8rem', padding: '0.3rem 0.6rem' }}
                    onClick={() => setDate(activeShiftDate)}
                  >
                    📅 Today
                  </button>
                  <button className={styles.secondaryButton} style={{ padding: '0.3rem 0.6rem' }} onClick={() => setDate(d => addDays(d, -1))} title="Previous day">‹</button>
                  <input type="date" className={styles.searchInput} value={date} max={activeShiftDate} onChange={e => e.target.value && setDate(e.target.value)} />
                  <button className={styles.secondaryButton} style={{ padding: '0.3rem 0.6rem' }} onClick={() => setDate(d => addDays(d, 1))} disabled={date >= activeShiftDate} title="Next day">›</button>
                </div>
              )}

              {/* Admin Clear Sales Helper (Only visible for 1d when allowed to edit) */}
              {period === '1d' && !noSales1d && canEdit && (
                <button
                  className={styles.secondaryButton}
                  style={{ fontSize: '0.8rem', padding: '0.35rem 0.65rem', color: 'var(--danger)', borderColor: 'rgba(255,23,68,0.3)' }}
                  onClick={async () => {
                    if (!store) return;
                    if (!confirm(`Are you sure you want to remove all uploaded sales data for ${store.name} on ${date}? This will delete test dump records so you can re-upload clean files.`)) return;
                    setLoading(true);
                    try {
                      const { error } = await supabase.rpc('delete_sales_data', { p_store_id: store.id, p_date: date });
                      if (error) throw error;
                      await load();
                    } catch (err) {
                      console.error(err);
                      alert('Could not clear sales data: ' + (err instanceof Error ? err.message : String(err)));
                    } finally {
                      setLoading(false);
                    }
                  }}
                  title="Delete uploaded sales data for this date"
                >
                  🗑️ Clear Sales
                </button>
              )}
            </div>
          </div>

          {/* 4 STAT CARDS: Varies cleanly between 1 Day vs Multi-Day */}
          {period === '1d' ? (
            <div className={styles.statGrid} style={{ marginBottom: '1.25rem' }}>
              <div className={styles.statCard} style={{ borderLeft: `4px solid ${shiftMeta.openingCount >= rows.length && rows.length > 0 ? 'var(--success)' : 'var(--warning)'}` }}>
                <div className={styles.statLabel}>🌅 1. Opening Weigh ({shortDate(date)})</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem', color: shiftMeta.openingCount >= rows.length && rows.length > 0 ? 'var(--success)' : undefined }}>
                  {shiftMeta.openingCount} / {rows.length} weighed
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {shiftMeta.openingTime ? (
                    <>🕒 Recorded: <strong>{shiftMeta.openingTime}</strong>{shiftMeta.openingStaff ? ` · by ${shiftMeta.openingStaff}` : ''}</>
                  ) : (
                    '⏳ Opening weigh not entered yet'
                  )}
                </div>
              </div>

              <div className={styles.statCard} style={{ borderLeft: `4px solid ${shiftMeta.closingCount >= rows.length && rows.length > 0 ? 'var(--success)' : 'var(--warning)'}` }}>
                <div className={styles.statLabel}>🌙 2. Closing Weigh ({shortDate(date)})</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem', color: shiftMeta.closingCount >= rows.length && rows.length > 0 ? 'var(--success)' : undefined }}>
                  {shiftMeta.closingCount} / {rows.length} weighed
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {shiftMeta.closingTime ? (
                    <>🕒 Recorded: <strong>{shiftMeta.closingTime}</strong>{shiftMeta.closingStaff ? ` · by ${shiftMeta.closingStaff}` : ''}</>
                  ) : (
                    '⏳ Closing weigh pending (weighed after last bill)'
                  )}
                </div>
              </div>

              <div className={styles.statCard} style={{ borderLeft: `4px solid ${shiftMeta.hasItems ? 'var(--success)' : 'var(--warning)'}` }}>
                <div className={styles.statLabel}>📄 3. Rista POS Sales ({shortDate(date)})</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem', color: shiftMeta.hasItems ? 'var(--success)' : undefined }}>
                  {shiftMeta.salesNet !== null ? inr(shiftMeta.salesNet) : shiftMeta.hasItems ? grams(totalSold1d) : 'Pending Upload'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {shiftMeta.hasItems ? (
                    <>Sold: <strong>{(totalSold1d / 1000).toFixed(2)} kg</strong>{shiftMeta.salesTime ? ` · 🕒 ${shiftMeta.salesTime}` : ''}</>
                  ) : (
                    '⏳ Upload Sales Summary + Sales By Items'
                  )}
                </div>
              </div>

              <div className={styles.statCard} style={{ borderLeft: `4px solid ${noSales1d ? 'var(--border-color)' : totalShortageGrams1d > 0 ? 'var(--danger)' : 'var(--success)'}` }}>
                <div className={styles.statLabel}>⚖️ 4. Shift Shortage (After Allowance)</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem', color: noSales1d ? 'var(--text-secondary)' : totalShortageGrams1d > 0 ? 'var(--danger)' : 'var(--success)' }}>
                  {noSales1d
                    ? 'Pending Sales'
                    : totalShortageGrams1d > 0
                      ? totalShortageGrams1d >= 1000
                        ? `${(totalShortageGrams1d / 1000).toFixed(2)} kg`
                        : `${Math.round(totalShortageGrams1d)} g`
                      : '0 g (None)'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {noSales1d
                    ? 'Awaiting Sales By Items upload'
                    : over1d.length > 0
                      ? `${over1d.length} flavour${over1d.length > 1 ? 's' : ''} over allowance (${grams(totalAllowanceGrams1d)} allow.)`
                      : `All flavours within allowance (${grams(totalAllowanceGrams1d)})`}
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.statGrid} style={{ marginBottom: '1.25rem' }}>
              <div className={styles.statCard} style={{ borderLeft: '4px solid var(--accent-primary)' }}>
                <div className={styles.statLabel}>📦 Inward Deliveries Received</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem' }}>
                  {periodMeta.totalReceivedBoxes} boxes
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {(periodMeta.totalReceivedGrams / 1000).toFixed(2)} kg total bulk stock added
                </div>
              </div>

              <div className={styles.statCard} style={{ borderLeft: `4px solid ${periodMeta.salesDaysCount > 0 ? 'var(--success)' : 'var(--warning)'}` }}>
                <div className={styles.statLabel}>📄 Rista POS Sales ({periodMeta.salesDaysCount}/{periodMeta.totalDays} Days)</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem', color: periodMeta.salesDaysCount > 0 ? 'var(--success)' : undefined }}>
                  {(periodMeta.totalSoldGrams / 1000).toFixed(2)} kg
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {periodMeta.totalNetSales > 0 ? `${inr(periodMeta.totalNetSales)} net revenue` : 'Upload Sales By Items'}
                </div>
              </div>

              <div className={styles.statCard} style={{ borderLeft: '4px solid var(--border-color)' }}>
                <div className={styles.statLabel}>🗑️ Logged Wastage</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem' }}>
                  {periodMeta.totalWastedGrams >= 1000 ? `${(periodMeta.totalWastedGrams / 1000).toFixed(2)} kg` : `${Math.round(periodMeta.totalWastedGrams)} g`}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  Damages, drops, or expired stock logged
                </div>
              </div>

              <div className={styles.statCard} style={{ borderLeft: `4px solid ${!periodMeta.hasAnySales ? 'var(--border-color)' : totalShortageGramsPeriod > 0 ? 'var(--danger)' : 'var(--success)'}` }}>
                <div className={styles.statLabel}>⚖️ Period Net Shortage ({periodMeta.totalDays} Days)</div>
                <div className={styles.statValue} style={{ fontSize: '1.35rem', color: !periodMeta.hasAnySales ? 'var(--text-secondary)' : totalShortageGramsPeriod > 0 ? 'var(--danger)' : 'var(--success)' }}>
                  {!periodMeta.hasAnySales
                    ? 'Pending Sales'
                    : totalShortageGramsPeriod > 0
                      ? totalShortageGramsPeriod >= 1000
                        ? `${(totalShortageGramsPeriod / 1000).toFixed(2)} kg`
                        : `${Math.round(totalShortageGramsPeriod)} g`
                      : '0 g (None)'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {!periodMeta.hasAnySales
                    ? 'Upload Sales By Items'
                    : overPeriod.length > 0
                      ? `${overPeriod.length} flavour${overPeriod.length > 1 ? 's' : ''} over allowance (${grams(totalAllowanceGramsPeriod)} allow.)`
                      : `All flavours within allowance (${grams(totalAllowanceGramsPeriod)})`}
                </div>
              </div>
            </div>
          )}

          {/* SHORTAGE BIFURCATION CARD */}
          {((period === '1d' && !noSales1d && over1d.length > 0) || (period !== '1d' && periodMeta.hasAnySales && overPeriod.length > 0)) && (
            <div className={styles.card} style={{ marginBottom: '1.5rem', border: '1px solid rgba(255,23,68,0.3)', background: 'rgba(255,23,68,0.03)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h3 style={{ margin: 0, color: 'var(--danger)', fontSize: '1.15rem' }}>
                    🚨 {period === '1d' ? 'Shift Shortage Bifurcation' : `Cumulative ${periodMeta.totalDays}-Day Shortage Bifurcation`} ({grams(period === '1d' ? totalShortageGrams1d : totalShortageGramsPeriod)} total)
                  </h3>
                  <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Consumption exceeded POS sales + tasting allowance. Ranked by highest loss (grams &amp; kg):
                  </p>
                </div>
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className={styles.stickyCol}>Flavour</th>
                      <th className={styles.alignRight}>Used from Tub</th>
                      <th className={styles.alignRight}>Sold (POS)</th>
                      <th className={styles.alignRight}>Allowance</th>
                      <th className={styles.alignRight}>Wasted</th>
                      <th className={styles.alignRight}>Shortage (g)</th>
                      <th className={styles.alignRight}>Shortage (kg)</th>
                      <th className={styles.alignCenter}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const allOver = [...(period === '1d' ? over1d : overPeriod)].sort((a, b) => b.shortageGrams - a.shortageGrams);
                      const iceCreamOver = allOver.filter(r => !/roll cake/i.test(r.range_name || '') && !/roll cake/i.test(r.flavour || ''));
                      const rollCakeOver = allOver.filter(r => /roll cake/i.test(r.range_name || '') || /roll cake/i.test(r.flavour || ''));
                      const groups = [
                        { label: '🍨 Ice Cream', rows: iceCreamOver },
                        { label: '🍰 Roll Cake', rows: rollCakeOver },
                      ].filter(g => g.rows.length > 0);
                      return groups.map(g => (
                        <React.Fragment key={g.label}>
                          <tr>
                            <td colSpan={8} style={{ fontWeight: 700, fontSize: '0.8rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-secondary)', background: 'rgba(255,255,255,0.03)', padding: '0.5rem 0.75rem' }}>
                              {g.label} ({g.rows.length})
                            </td>
                          </tr>
                          {g.rows.map(r => (
                            <React.Fragment key={r.item_id}>
                            <tr style={{ background: 'rgba(255,23,68,0.05)' }}>
                              <td className={styles.stickyCol} style={{ fontWeight: 600 }}>
                                {r.flavour}
                                <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{r.range_name}</div>
                              </td>
                              <td className={styles.alignRight}>{grams(r.used)}</td>
                              <td className={styles.alignRight}>{renderSoldCell(r.item_id, r.sold, `over-${r.item_id}`)}</td>
                              <td className={styles.alignRight}>
                                <div style={{ fontWeight: 600 }}>{grams('calculatedAllowance' in r ? r.calculatedAllowance : r.allowance)}</div>
                                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                  {(('calculatedAllowance' in r ? r.calculatedAllowance : r.allowance) ?? 0) > Math.round((r.sold || 0) * ((r.allowancePercent ?? 5) / 100))
                                    ? 'Base buffer (tasting & thaw)'
                                    : `${r.allowancePercent ?? 5}% of sales`}
                                </div>
                              </td>
                              <td className={styles.alignRight}>{r.wasted ? grams(r.wasted) : '—'}</td>
                              <td className={styles.alignRight} style={{ fontWeight: 700, color: 'var(--danger)', fontSize: '1.05rem' }}>
                                +{grams(r.shortageGrams)}
                              </td>
                              <td className={styles.alignRight} style={{ fontWeight: 700, color: 'var(--danger)' }}>
                                +{(r.shortageGrams / 1000).toFixed(3)} kg
                              </td>
                              <td className={styles.alignCenter}>
                                <span className={styles.badgeDanger}>⚠ OVER LIMIT</span>
                              </td>
                            </tr>
                            {renderSoldBreakdownRow(r.item_id, `over-${r.item_id}`, 8)}
                            </React.Fragment>
                          ))}
                        </React.Fragment>
                      ));
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {error && <div className={styles.card} style={{ color: 'var(--danger)' }}>Could not load: {error}</div>}
          {period === '1d' && noSales1d && (
            <div className={styles.card} style={{ color: 'var(--warning)' }}>
              ⚠ Sales By Items is not uploaded for {fmtDate(date)} — sold is 0, so flavour sales consumption is pending.
            </div>
          )}
          {period !== '1d' && !periodMeta.hasAnySales && (
            <div className={styles.card} style={{ color: 'var(--warning)' }}>
              ⚠ No Sales By Items files uploaded for this period window — upload daily sales to compute sold consumption.
            </div>
          )}
          {unmatched > 0 && (
            <div className={styles.card}>
              ⚠ {unmatched} Rista sales line(s) aren&apos;t matched to a flavour + size.{' '}
              <Link href="/super-admin/items?brand=br&tab=matching" className={styles.secondaryButton}>Match them in Items</Link>
            </div>
          )}
          {overnightBreaks.length > 0 && (
            <div
              className={styles.card}
              style={{
                border: phantomBulkBreaks.length > 0 ? '1px solid rgba(239, 68, 68, 0.5)' : '1px solid rgba(245, 158, 11, 0.45)',
                background: phantomBulkBreaks.length > 0 ? 'rgba(239, 68, 68, 0.06)' : 'rgba(245, 158, 11, 0.05)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.95rem', color: phantomBulkBreaks.length > 0 ? '#ef4444' : 'var(--warning)' }}>
                    🔍 Stock Continuity Breaks Found ({overnightBreaks.length})
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                    {phantomBulkBreaks.length > 0 && (
                      <span style={{ color: '#ef4444', fontWeight: 600, marginRight: '0.75rem' }}>
                        🚨 {phantomBulkBreaks.length} New Packed Bulk without Inward
                      </span>
                    )}
                    {overnightGainBreaks.length > 0 && (
                      <span style={{ color: 'var(--warning)', fontWeight: 600, marginRight: '0.75rem' }}>
                        ⚠️ {overnightGainBreaks.length} Overnight Gain
                      </span>
                    )}
                    {overnightDropBreaks.length > 0 && (
                      <span style={{ color: 'var(--warning)' }}>
                        🌙 {overnightDropBreaks.length} Overnight Drop
                      </span>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <Link href="/store/deliveries" className={styles.secondaryButton} style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}>
                    + Add Stock Inward
                  </Link>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setShowBreaksPanel(prev => !prev)}
                    style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
                  >
                    {showBreaksPanel ? 'Hide Details ▲' : 'Show Details ▼'}
                  </button>
                </div>
              </div>

              {showBreaksPanel && (
                <div style={{ overflowX: 'auto', marginTop: '0.75rem' }}>
                  <table className={styles.table} style={{ fontSize: '0.82rem' }}>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Flavour</th>
                        <th>Issue</th>
                        <th className={styles.alignRight}>Prev Closing → Opening</th>
                        <th className={styles.alignRight}>Diff</th>
                        <th className={styles.alignRight}>Inward</th>
                        <th className={styles.alignCenter}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overnightBreaks.map((b, idx) => (
                        <tr key={`${b.date}-${b.item_id}-${idx}`}>
                          <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{shortDate(b.date)}</td>
                          <td style={{ fontWeight: 600 }}>{b.flavour}</td>
                          <td>
                            {b.type === 'PHANTOM_BULK' ? (
                              <span className={styles.badgeDanger}>🚨 New Bulk (No Inward)</span>
                            ) : b.type === 'OVERNIGHT_GAIN' ? (
                              <span className={styles.badgeWarning}>⚠️ Overnight Gain</span>
                            ) : (
                              <span className={styles.badgeWarning}>🌙 Overnight Drop</span>
                            )}
                          </td>
                          <td className={styles.alignRight} style={{ whiteSpace: 'nowrap' }}>
                            <span>
                              {b.prevUnopened} box ({grams(b.prevGrams)}) → <strong>{b.currUnopened} box ({grams(b.currGrams)})</strong>
                            </span>
                          </td>
                          <td
                            className={styles.alignRight}
                            style={{
                              whiteSpace: 'nowrap',
                              fontWeight: 700,
                              color: b.type === 'PHANTOM_BULK' ? 'var(--danger)' : 'var(--warning)',
                            }}
                          >
                            {b.boxDiff !== 0 ? `${b.boxDiff > 0 ? '+' : ''}${b.boxDiff} box · ` : ''}
                            {signedGrams(b.gramDiff)}
                          </td>
                          <td className={styles.alignRight} style={{ whiteSpace: 'nowrap', color: b.inwardBoxes === 0 && b.boxDiff > 0 ? 'var(--danger)' : 'var(--text-secondary)' }}>
                            {b.inwardBoxes > 0 || b.inwardGrams > 0 ? `${b.inwardBoxes} box (${grams(b.inwardGrams)})` : '0 (None)'}
                          </td>
                          <td className={styles.alignCenter} style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center' }}>
                              {period !== '1d' && (
                                <button
                                  type="button"
                                  className={styles.secondaryButton}
                                  style={{ fontSize: '0.74rem', padding: '0.2rem 0.5rem' }}
                                  onClick={() => {
                                    setDate(b.date);
                                    setPeriod('1d');
                                  }}
                                >
                                  Inspect Day →
                                </button>
                              )}
                              {canEdit && (
                                <button
                                  type="button"
                                  className={styles.secondaryButton}
                                  style={{ fontSize: '0.74rem', padding: '0.2rem 0.5rem' }}
                                  onClick={() =>
                                    openEditModal(
                                      b.item_id,
                                      b.flavour,
                                      'opening',
                                      b.date,
                                      b.currUnopened,
                                      b.currOpenGross,
                                      null
                                    )
                                  }
                                >
                                  ✏️ Fix Opening
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {period === '1d' && dayTemps.length > 0 && (
            <div className={styles.card} style={{ border: '1px solid rgba(59, 130, 246, 0.3)', background: 'rgba(59, 130, 246, 0.04)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.92rem', marginBottom: '0.5rem' }}>
                🌡️ Spot-Check Temperatures ({fmtDate(date)})
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
                {dayTemps.map(t => (
                  <div
                    key={t.item_id}
                    style={{
                      padding: '0.45rem 0.7rem',
                      borderRadius: '6px',
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border-color)',
                      fontSize: '0.8rem',
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>
                      {t.flavour}{' '}
                      {t.side && (
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontWeight: 400 }}>
                          ({t.side === 'left' ? 'Left' : 'Right'})
                        </span>
                      )}
                    </div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                      🌅 {t.openingTemp !== null ? `${t.openingTemp}°C` : '—'} · 🌙 {t.closingTemp !== null ? `${t.closingTemp}°C` : '—'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filter Bar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', margin: '0.5rem 0 1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', flex: 1 }}>
              <input
                type="text"
                className={styles.searchInput}
                style={{ minWidth: 200, maxWidth: 320 }}
                placeholder="Search flavour…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.88rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={onlyProblems} onChange={e => setOnlyProblems(e.target.checked)} /> Only show problems
              </label>
            </div>
            <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Formula: <strong>Expected</strong> = Start + Received − Sold − Wasted · <strong>Gap</strong> = Used − Sold − Wasted
            </span>
          </div>

          {loading ? (
            <div className={styles.loading}>Loading reconciliation…</div>
          ) : period === '1d' ? (
            /* 1-DAY SHIFT TABLE */
            <div className={styles.card} style={{ overflowX: 'auto' }}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.stickyCol}>Flavour</th>
                    <th className={styles.alignRight}>
                      🌅 Opening
                      {shiftMeta.openingTime && <div style={{ fontSize: '0.7rem', fontWeight: 400, color: 'var(--text-secondary)' }}>{shiftMeta.openingTime}</div>}
                    </th>
                    <th className={styles.alignRight}>Received</th>
                    <th className={styles.alignRight}>
                      🌙 Closing
                      {shiftMeta.closingTime && <div style={{ fontSize: '0.7rem', fontWeight: 400, color: 'var(--text-secondary)' }}>{shiftMeta.closingTime}</div>}
                    </th>
                    <th className={styles.alignRight}>Used</th>
                    <th className={styles.alignRight}>Sold (POS)</th>
                    <th className={styles.alignRight}>Wasted</th>
                    <th className={styles.alignRight}>Gap</th>
                    <th className={styles.alignRight}>Allowance</th>
                    <th className={styles.alignRight}>Overnight</th>
                    <th className={styles.alignCenter}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shown1d.map(r => {
                    const st = BR_STATUS[r.computedStatus] || { label: r.computedStatus, cls: 'badgeDefault', help: '' };
                    const isOver = r.computedStatus === 'OVER';
                    return (
                      <React.Fragment key={r.item_id}>
                      <tr className={isOver ? styles.tableRowOver : undefined}>
                        <td className={styles.stickyCol} style={{ fontWeight: 600 }}>
                          {r.flavour}
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{r.range_name}</div>
                          {(() => {
                            const sealedForRow = bulkTubs.filter(t => t.item_id === r.item_id && t.status === 'sealed');
                            const openedTodayForRow = bulkTubs.filter(t => t.item_id === r.item_id && t.opened_date === date);
                            if (!sealedForRow.length && !openedTodayForRow.length) return null;
                            return (
                              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.2rem', fontSize: '0.7rem' }}>
                                {sealedForRow.length > 0 && (
                                  <span style={{ color: '#9aa4ff', fontWeight: 600 }}>
                                    ❄️ {sealedForRow.map(t => `${Math.round(t.gross_grams)}g`).join(' · ')}
                                  </span>
                                )}
                                {openedTodayForRow.length > 0 && (
                                  <span style={{ color: '#69f0ae', fontWeight: 600 }}>
                                    🍨 Opened: {openedTodayForRow.map(t => `${Math.round(t.gross_grams)}g`).join(', ')}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          {breaksByItem[r.item_id]?.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setDate(breaksByItem[r.item_id][0].date);
                                setPeriod('1d');
                              }}
                              style={{
                                marginTop: '0.25rem',
                                fontSize: '0.68rem',
                                padding: '0.15rem 0.4rem',
                                borderRadius: '4px',
                                border: breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK')
                                  ? '1px solid rgba(239,68,68,0.45)'
                                  : '1px solid rgba(245,158,11,0.45)',
                                background: breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK')
                                  ? 'rgba(239,68,68,0.12)'
                                  : 'rgba(245,158,11,0.12)',
                                color: breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK') ? '#fca5a5' : 'var(--warning)',
                                cursor: 'pointer',
                                fontWeight: 600,
                              }}
                              title="Click to jump directly to the day this continuity break occurred"
                            >
                              {breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK') ? '🚨' : '⚠️'}{' '}
                              {breaksByItem[r.item_id].length} break{breaksByItem[r.item_id].length > 1 ? 's' : ''} ({shortDate(breaksByItem[r.item_id][0].date)})
                            </button>
                          )}
                        </td>
                        <td className={styles.alignRight}>
                          <div className={styles.countCell}>
                            <span>{r.opening !== null ? grams(r.opening) : '—'}</span>
                            {canEdit && (
                              <button
                                className={styles.editCellBtn}
                                onClick={() => openEditModal(r.item_id, r.flavour, 'opening')}
                                title="Edit opening count"
                              >
                                ✏️ Edit
                              </button>
                            )}
                          </div>
                        </td>
                        <td className={styles.alignRight}>{r.received ? grams(r.received) : '—'}</td>
                        <td className={styles.alignRight}>
                          <div className={styles.countCell}>
                            <span>{r.closing !== null ? grams(r.closing) : <span style={{ color: 'var(--text-secondary)' }}>Pending weigh</span>}</span>
                            {canEdit && (
                              <button
                                className={styles.editCellBtn}
                                onClick={() => openEditModal(r.item_id, r.flavour, 'closing')}
                                title="Edit closing count"
                              >
                                ✏️ Edit
                              </button>
                            )}
                          </div>
                        </td>
                        <td className={styles.alignRight}>{r.used !== null ? grams(r.used) : '—'}</td>
                        <td className={styles.alignRight}>{renderSoldCell(r.item_id, r.sold, `main-${r.item_id}`)}</td>
                        <td className={styles.alignRight}>{r.wasted ? grams(r.wasted) : '—'}</td>
                        <td className={styles.alignRight} style={{ fontWeight: 600, color: isOver ? 'var(--danger)' : undefined }}>
                          {signedGrams(r.gap)}
                        </td>
                        <td className={styles.alignRight}>
                          <div style={{ fontWeight: 600 }}>{grams(r.calculatedAllowance)}</div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                            {r.calculatedAllowance > Math.round((r.sold || 0) * ((r.allowancePercent ?? 5) / 100))
                              ? '20 g base (tasting & thaw)'
                              : `${r.allowancePercent ?? 5}% of sales`}
                          </div>
                        </td>
                        <td
                          className={styles.alignRight}
                          style={{
                            color: breaksByItem[r.item_id]?.some(b => b.type === 'PHANTOM_BULK')
                              ? 'var(--danger)'
                              : (r.overnight_change ?? 0) < -50 || (r.overnight_change ?? 0) > 100
                                ? 'var(--warning)'
                                : undefined,
                            fontWeight: breaksByItem[r.item_id]?.length ? 700 : undefined,
                          }}
                        >
                          {signedGrams(r.overnight_change)}
                          {breaksByItem[r.item_id]?.some(b => b.type === 'PHANTOM_BULK') && (
                            <div style={{ fontSize: '0.68rem', color: 'var(--danger)' }}>🚨 +bulk no inward</div>
                          )}
                        </td>
                        <td className={styles.alignCenter}>
                          <span className={styles[st.cls]} title={st.help}>{st.label}</span>
                        </td>
                      </tr>
                      {renderSoldBreakdownRow(r.item_id, `main-${r.item_id}`, 11)}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            /* MULTI-DAY PERIOD TABLE (7d / 15d / 30d / Custom) */
            <div className={styles.card} style={{ overflowX: 'auto' }}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.stickyCol}>Flavour</th>
                    <th className={styles.alignRight}>Starting Stock</th>
                    <th className={styles.alignRight}>Received (+)</th>
                    <th className={styles.alignRight}>Sold (POS) (-)</th>
                    <th className={styles.alignRight}>Wasted (-)</th>
                    <th className={styles.alignRight}>Expected</th>
                    <th className={styles.alignRight}>Actual Closing</th>
                    <th className={styles.alignRight}>Gap (Shortage)</th>
                    <th className={styles.alignRight}>Allowance</th>
                    <th className={styles.alignCenter}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shownPeriod.map(r => {
                    const st = BR_STATUS[r.status] || { label: r.status, cls: 'badgeDefault', help: '' };
                    const isOver = r.status === 'OVER';
                    return (
                      <React.Fragment key={r.item_id}>
                      <tr className={isOver ? styles.tableRowOver : undefined}>
                        <td className={styles.stickyCol} style={{ fontWeight: 600 }}>
                          {r.flavour}
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{r.range_name}</div>
                          {(() => {
                            const sealedForRow = bulkTubs.filter(t => t.item_id === r.item_id && t.status === 'sealed');
                            const openedTodayForRow = bulkTubs.filter(t => t.item_id === r.item_id && t.opened_date === date);
                            if (!sealedForRow.length && !openedTodayForRow.length) return null;
                            return (
                              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.2rem', fontSize: '0.7rem' }}>
                                {sealedForRow.length > 0 && (
                                  <span style={{ color: '#9aa4ff', fontWeight: 600 }}>
                                    ❄️ {sealedForRow.map(t => `${Math.round(t.gross_grams)}g`).join(' · ')}
                                  </span>
                                )}
                                {openedTodayForRow.length > 0 && (
                                  <span style={{ color: '#69f0ae', fontWeight: 600 }}>
                                    🍨 Opened: {openedTodayForRow.map(t => `${Math.round(t.gross_grams)}g`).join(', ')}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          {breaksByItem[r.item_id]?.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setDate(breaksByItem[r.item_id][0].date);
                                setPeriod('1d');
                              }}
                              style={{
                                marginTop: '0.25rem',
                                fontSize: '0.68rem',
                                padding: '0.15rem 0.4rem',
                                borderRadius: '4px',
                                border: breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK')
                                  ? '1px solid rgba(239,68,68,0.45)'
                                  : '1px solid rgba(245,158,11,0.45)',
                                background: breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK')
                                  ? 'rgba(239,68,68,0.12)'
                                  : 'rgba(245,158,11,0.12)',
                                color: breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK') ? '#fca5a5' : 'var(--warning)',
                                cursor: 'pointer',
                                fontWeight: 600,
                              }}
                              title="Click to jump directly to the day this continuity break occurred"
                            >
                              {breaksByItem[r.item_id].some(b => b.type === 'PHANTOM_BULK') ? '🚨' : '⚠️'}{' '}
                              {breaksByItem[r.item_id].length} break{breaksByItem[r.item_id].length > 1 ? 's' : ''} ({shortDate(breaksByItem[r.item_id][0].date)})
                            </button>
                          )}
                        </td>
                        <td className={styles.alignRight}>
                          <div className={styles.countCell}>
                            <div>
                              <div style={{ fontWeight: 600 }}>{r.opening !== null ? grams(r.opening) : '—'}</div>
                              {r.opening !== null && r.opening_date && (
                                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                  {shortDate(r.opening_date)} {r.opening_session === 'opening' ? '🌅' : '🌙'}
                                </div>
                              )}
                            </div>
                            {canEdit && r.opening_date && (
                              <button
                                className={styles.editCellBtn}
                                onClick={() => openEditModal(
                                  r.item_id,
                                  r.flavour,
                                  (r.opening_session as 'opening' | 'closing') || 'opening',
                                  r.opening_date!,
                                  r.opening_unopened_boxes,
                                  r.opening_open_box_gross,
                                  periodStaffMap[r.item_id]?.opening_staff_id ?? null
                                )}
                                title={`Edit opening count for ${r.flavour} on ${r.opening_date}`}
                              >
                                ✏️
                              </button>
                            )}
                          </div>
                        </td>
                        <td className={styles.alignRight}>
                          {r.received > 0 ? (
                            <>
                              <div style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>+{grams(r.received)}</div>
                              <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                {r.received_boxes ? `${r.received_boxes} box${r.received_boxes > 1 ? 'es' : ''}` : boxesLabel(r.received)}
                              </div>
                            </>
                          ) : '—'}
                        </td>
                        <td className={styles.alignRight}>
                          <div style={{ fontWeight: 600 }}>{grams(r.sold)}</div>
                          {r.sold > 0 && <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{(r.sold / 1000).toFixed(2)} kg</div>}
                        </td>
                        <td className={styles.alignRight}>{r.wasted ? grams(r.wasted) : '—'}</td>
                        <td className={styles.alignRight} style={{ fontWeight: 600 }}>
                          {r.expected_closing !== null ? grams(r.expected_closing) : '—'}
                        </td>
                        <td className={styles.alignRight}>
                          <div className={styles.countCell}>
                            <div>
                              <div style={{ fontWeight: 600 }}>{r.closing !== null ? grams(r.closing) : '—'}</div>
                              {r.closing !== null && r.closing_date && (
                                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                                  {shortDate(r.closing_date)} {r.closing_session === 'closing' ? '🌙' : '🌅'}
                                </div>
                              )}
                            </div>
                            {canEdit && r.closing_date && (
                              <button
                                className={styles.editCellBtn}
                                onClick={() => openEditModal(
                                  r.item_id,
                                  r.flavour,
                                  (r.closing_session as 'opening' | 'closing') || 'closing',
                                  r.closing_date!,
                                  r.closing_unopened_boxes,
                                  r.closing_open_box_gross,
                                  periodStaffMap[r.item_id]?.closing_staff_id ?? null
                                )}
                                title={`Edit closing count for ${r.flavour} on ${r.closing_date}`}
                              >
                                ✏️
                              </button>
                            )}
                          </div>
                        </td>
                        <td className={styles.alignRight} style={{ fontWeight: 700, color: isOver ? 'var(--danger)' : undefined }}>
                          <div>{signedGrams(r.gap)}</div>
                          {r.sold > 0 && r.gap !== null && (
                            <div
                              style={{
                                fontSize: '0.7rem',
                                fontWeight: 500,
                                color: (r.gap - (r.allowance ?? 0)) >= 50 ? 'var(--danger)' : 'var(--text-secondary)',
                              }}
                              title="Historical gap as % of POS sales across this period"
                            >
                              {r.gap > 0 ? '+' : ''}{(Math.round((r.gap / r.sold) * 1000) / 10).toFixed(1)}% gap
                            </div>
                          )}
                        </td>
                        <td className={styles.alignRight}>
                          <div style={{ fontWeight: 600 }}>{grams(r.allowance)}</div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                            {r.allowance > Math.round(r.sold * ((r.allowancePercent ?? 5) / 100))
                              ? `${grams(r.allowance)} base (tasting & thaw)`
                              : `${r.allowancePercent ?? 5}% of sales`}
                          </div>
                        </td>
                        <td className={styles.alignCenter}>
                          <span className={styles[st.cls]} title={st.help}>{st.label}</span>
                        </td>
                      </tr>
                      {renderSoldBreakdownRow(r.item_id, `main-${r.item_id}`, 10)}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* TAB 2: CURRENT INVENTORY ON HAND */}
      {activeTab === 'inventory' && (() => {
        const isManager = profile?.role === 'super_admin' || profile?.role === 'admin';

        // Compute full store stock valuation across Ice Cream Bulk + Roll Cakes + all Non-Bulk categories (TJUK pricing)
        const catVal: Record<string, number> = {
          'Ice Cream Bulk': 0,
          'Prepack': 0,
          'Cakes': 0,
          'Bakery & Waffles': 0,
          'Syrups & Spreads': 0,
          'Sticks & Bars': 0,
        };
        const bulkTierVal: Record<string, number> = {};
        let rollCakeVal = 0;
        let nonBulkCakeVal = 0;
        const catCountLabel: Record<string, string> = {};

        let bulkKg = 0;
        let bulkFlavoursInStock = 0;
        let rollCakesInStock = 0;

        for (const item of inventory) {
          const val = computeBRItemStockValue({
            grams: Number(item.net_grams) || 0,
            name: item.name,
            categoryName: item.range_name,
            rate: item.rate,
            fullBoxGrams: item.full_box_grams,
            bulkPrice: item.bulk_price,
          });
          if (isRollCakeItem(item.name, item.range_name)) {
            catVal['Cakes'] += val;
            rollCakeVal += val;
            if ((Number(item.net_grams) || 0) > 0) rollCakesInStock += 1;
          } else {
            catVal['Ice Cream Bulk'] += val;
            const tier = item.range_name || 'Bulk';
            bulkTierVal[tier] = (bulkTierVal[tier] || 0) + val;
            bulkKg += (Number(item.net_grams) || 0) / 1000;
            if ((Number(item.net_grams) || 0) > 0) bulkFlavoursInStock += 1;
          }
        }

        const nonBulkCountByCat: Record<string, number> = {};
        const nonBulkPcsByCat: Record<string, number> = {};
        for (const nb of nonBulkStock) {
          const grp = nb.category_group || 'Other';
          const val = nb.live_value;
          catVal[grp] = (catVal[grp] || 0) + val;
          if (grp === 'Cakes') nonBulkCakeVal += val;
          if (nb.live_qty > 0) {
            nonBulkCountByCat[grp] = (nonBulkCountByCat[grp] || 0) + 1;
            if (nb.unit === 'pcs' || nb.unit === 'pack') {
              nonBulkPcsByCat[grp] = (nonBulkPcsByCat[grp] || 0) + nb.live_qty;
            }
          }
        }

        catCountLabel['Ice Cream Bulk'] = `${bulkKg.toFixed(1)} kg · ${bulkFlavoursInStock} flavours`;
        catCountLabel['Prepack'] = `${nonBulkPcsByCat['Prepack'] || 0} pcs · ${nonBulkCountByCat['Prepack'] || 0} SKUs`;
        catCountLabel['Cakes'] = `${nonBulkPcsByCat['Cakes'] || 0} cakes${rollCakesInStock > 0 ? ` + ${rollCakesInStock} roll flavours` : ''}`;
        catCountLabel['Bakery & Waffles'] = `${nonBulkPcsByCat['Bakery & Waffles'] || 0} pcs · ${nonBulkCountByCat['Bakery & Waffles'] || 0} items`;
        catCountLabel['Syrups & Spreads'] = `${nonBulkCountByCat['Syrups & Spreads'] || 0} items in stock`;
        catCountLabel['Sticks & Bars'] = `${nonBulkPcsByCat['Sticks & Bars'] || 0} pcs`;

        const orderedCats = [
          ...STOCK_CATEGORY_ORDER,
          ...Object.keys(catVal).filter(k => !(STOCK_CATEGORY_ORDER as readonly string[]).includes(k)),
        ];
        const grandTotalVal = Object.values(catVal).reduce((s, v) => s + v, 0);

        const qInv = invSearch.trim().toLowerCase();
        const shownBulkRows = filteredInventory.filter(i => {
          if (invCategoryFilter === 'all') return true;
          if (invCategoryFilter === 'Ice Cream Bulk') return !isRollCakeItem(i.name, i.range_name);
          if (invCategoryFilter === 'Cakes') return isRollCakeItem(i.name, i.range_name);
          return false;
        });

        const shownNonBulkRows = nonBulkStock
          .filter(nb => {
            if (invCategoryFilter !== 'all' && nb.category_group !== invCategoryFilter) return false;
            if (hideZeroNonBulk && nb.live_qty <= 0 && editingNonBulkId !== nb.id) return false;
            if (!qInv) return true;
            return (
              nb.item_name.toLowerCase().includes(qInv) ||
              nb.flavour.toLowerCase().includes(qInv) ||
              nb.sub_category.toLowerCase().includes(qInv) ||
              nb.category_group.toLowerCase().includes(qInv)
            );
          })
          .sort((a, b) => (b.live_qty > 0 ? 1 : 0) - (a.live_qty > 0 ? 1 : 0) || a.sort_order - b.sort_order || a.item_name.localeCompare(b.item_name));

        const showBulkSection =
          invCategoryFilter === 'all' ||
          invCategoryFilter === 'Ice Cream Bulk' ||
          invCategoryFilter === 'Cakes';

        const showNonBulkSection = invCategoryFilter !== 'Ice Cream Bulk';
        const nonBulkInStockCount = nonBulkStock.filter(n => n.live_qty > 0).length;

        return (
          <>
            <div className={styles.statGrid} style={{ marginBottom: '1.25rem' }}>
              <div className={styles.statCard}>
                <div className={styles.statLabel}>Total Ice Cream in Store</div>
                <div className={styles.statValue}>{(totalInventoryGrams / 1000).toFixed(2)} kg</div>
              </div>
              <div className={styles.statCard}>
                <div className={styles.statLabel}>Total Packed (Sealed) Boxes</div>
                <div className={styles.statValue}>{totalBoxes} boxes</div>
              </div>
              <div className={styles.statCard}>
                <div className={styles.statLabel}>Items in Stock</div>
                <div className={styles.statValue}>{flavoursWithStock + nonBulkInStockCount}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  {flavoursWithStock}/{inventory.length} bulk &amp; roll · {nonBulkInStockCount}/{nonBulkStock.length} non-bulk
                </div>
              </div>
              {isManager && (
                <div className={styles.statCard} style={{ borderLeft: '4px solid var(--accent-primary, #6366f1)' }}>
                  <div className={styles.statLabel}>💰 Total Store Stock Value (TJUK)</div>
                  <div className={styles.statValue}>{inr(grandTotalVal)}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '0.25rem', lineHeight: 1.4 }}>
                    {orderedCats
                      .filter(c => (catVal[c] || 0) > 0)
                      .map(c => `${c}: ${inr(catVal[c])}`)
                      .join(' · ') || 'No stock value'}
                  </div>
                </div>
              )}
            </div>

            {/* CATEGORY-WISE STOCK VALUE BREAKDOWN (TJUK PRICING) */}
            {isManager && (
              <div className={styles.card} style={{ marginBottom: '1.25rem', padding: '1rem 1.15rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>
                      📊 Stock Value Breakup by Category (TJUK Landing Cost incl. GST)
                    </div>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                      Click any category to filter the inventory table below · Grand Total: <strong>{inr(grandTotalVal)}</strong>
                    </div>
                  </div>
                  {invCategoryFilter !== 'all' && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem' }}
                      onClick={() => setInvCategoryFilter('all')}
                    >
                      Show All Categories
                    </button>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: '0.7rem' }}>
                  {orderedCats.map(cat => {
                    const val = catVal[cat] || 0;
                    const pct = grandTotalVal > 0 ? Math.round((val / grandTotalVal) * 100) : 0;
                    const meta = STOCK_CATEGORY_META[cat] || { icon: '📦', color: '#64748b' };
                    const active = invCategoryFilter === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setInvCategoryFilter(active ? 'all' : cat)}
                        style={{
                          textAlign: 'left',
                          padding: '0.75rem 0.85rem',
                          borderRadius: '10px',
                          border: active ? `2px solid ${meta.color}` : '1px solid var(--border-color)',
                          borderLeft: `4px solid ${meta.color}`,
                          background: active ? 'rgba(99, 102, 241, 0.12)' : 'var(--bg-secondary)',
                          cursor: 'pointer',
                          color: 'inherit',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.25rem',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                          <span>{meta.icon} {cat}</span>
                          <span>{pct}%</span>
                        </div>
                        <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{inr(val)}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                          {catCountLabel[cat] || ''}
                        </div>
                        {cat === 'Ice Cream Bulk' && Object.keys(bulkTierVal).length > 0 && (
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.15rem', lineHeight: 1.35 }}>
                            {Object.entries(bulkTierVal)
                              .filter(([, v]) => v > 0)
                              .map(([t, v]) => `${t}: ${inr(v)}`)
                              .join(' · ')}
                          </div>
                        )}
                        {cat === 'Cakes' && (rollCakeVal > 0 || nonBulkCakeVal > 0) && (
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.15rem', lineHeight: 1.35 }}>
                            {nonBulkCakeVal > 0 ? `500g/350g: ${inr(nonBulkCakeVal)}` : ''}
                            {nonBulkCakeVal > 0 && rollCakeVal > 0 ? ' · ' : ''}
                            {rollCakeVal > 0 ? `Roll Cakes: ${inr(rollCakeVal)}` : ''}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SEARCH & FILTER BAR */}
            <div style={{ marginBottom: '1rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="text"
                className={styles.searchInput}
                style={{ flex: 1, minWidth: 220, maxWidth: 360 }}
                placeholder="Search flavour, prepack, cake, stick, syrup…"
                value={invSearch}
                onChange={e => setInvSearch(e.target.value)}
              />
              {nonBulkStock.length > 0 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.84rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={hideZeroNonBulk}
                    onChange={e => setHideZeroNonBulk(e.target.checked)}
                  />
                  Hide 0-stock non-bulk items
                </label>
              )}
              <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                {showBulkSection ? `${shownBulkRows.length} bulk/roll` : ''}
                {showBulkSection && showNonBulkSection ? ' · ' : ''}
                {showNonBulkSection ? `${shownNonBulkRows.length} non-bulk items` : ''}
              </span>
            </div>

            {loading ? (
              <div className={styles.loading}>Loading inventory…</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {/* TABLE 1: ICE CREAM BULKS & ROLL CAKES (WEIGHED DAILY) */}
                {showBulkSection && shownBulkRows.length > 0 && (
                  <div className={styles.card} style={{ overflowX: 'auto' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.92rem', marginBottom: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <span>🍨 Ice Cream Bulks &amp; Roll Cakes (Weighed Daily)</span>
                      {isManager && (
                        <span style={{ fontSize: '0.84rem', color: '#9aa4ff' }}>
                          Subtotal: {inr(shownBulkRows.reduce((s, i) => s + computeBRItemStockValue({
                            grams: Number(i.net_grams) || 0,
                            name: i.name,
                            categoryName: i.range_name,
                            rate: i.rate,
                            fullBoxGrams: i.full_box_grams,
                            bulkPrice: i.bulk_price,
                          }), 0))}
                        </span>
                      )}
                    </div>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th className={styles.stickyCol}>Flavour</th>
                          <th className={styles.alignRight}>Packed Boxes (Actual)</th>
                          <th className={styles.alignRight}>Scale Gross</th>
                          <th className={styles.alignRight}>Open Box Net</th>
                          <th className={styles.alignRight}>Total Stock (g)</th>
                          <th className={styles.alignRight}>Total Stock (kg)</th>
                          {isManager && <th className={styles.alignRight}>Value (TJUK)</th>}
                          <th>Last Counted (Shift Date)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownBulkRows.map(i => {
                          const tare = Number(i.tare_grams) > 0 ? Number(i.tare_grams) : EMPTY_BOX_GRAMS;
                          const openNet = i.open_box_gross > tare ? i.open_box_gross - tare : 0;
                          const rowVal = computeBRItemStockValue({
                            grams: Number(i.net_grams) || 0,
                            name: i.name,
                            categoryName: i.range_name,
                            rate: i.rate,
                            fullBoxGrams: i.full_box_grams,
                            bulkPrice: i.bulk_price,
                          });
                          return (
                            <tr key={i.item_id}>
                              <td className={styles.stickyCol} style={{ fontWeight: 600 }}>
                                {i.name}
                                <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{i.range_name}</div>
                              </td>
                              <td className={styles.alignRight}>
                                {i.unopened_boxes ? `${i.unopened_boxes} box${i.unopened_boxes > 1 ? 'es' : ''}` : '0'}
                                {(() => {
                                  const sealedForRow = bulkTubs.filter(t => t.item_id === i.item_id && t.status === 'sealed');
                                  if (!sealedForRow.length) return null;
                                  return (
                                    <div style={{ fontSize: '0.72rem', color: '#9aa4ff' }}>
                                      {sealedForRow.map(t => `${Math.round(t.gross_grams)}g`).join(', ')}
                                    </div>
                                  );
                                })()}
                              </td>
                              <td className={styles.alignRight}>{i.open_box_gross ? `${i.open_box_gross.toLocaleString('en-IN')} g` : '—'}</td>
                              <td className={styles.alignRight}>{openNet > 0 ? `${openNet.toLocaleString('en-IN')} g` : '—'}</td>
                              <td className={styles.alignRight} style={{ fontWeight: 700, color: i.net_grams > 0 ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                                {i.net_grams.toLocaleString('en-IN')} g
                              </td>
                              <td className={styles.alignRight} style={{ fontWeight: 700, color: i.net_grams > 0 ? 'var(--success)' : 'var(--text-secondary)' }}>
                                {(i.net_grams / 1000).toFixed(2)} kg
                              </td>
                              {isManager && (
                                <td className={styles.alignRight} style={{ fontWeight: 700, color: rowVal > 0 ? '#a5b4fc' : 'var(--text-secondary)' }}>
                                  {rowVal > 0 ? inr(rowVal) : '—'}
                                </td>
                              )}
                              <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                {i.last_date ? (
                                  <>
                                    {i.last_date === activeShiftDate ? `Active Shift (${fmtDate(i.last_date)})` : fmtDate(i.last_date)}{' '}
                                    {i.last_session === 'opening' ? '🌅 Opening' : '🌙 Closing'}
                                    {i.staff_name ? ` by ${i.staff_name}` : ''}
                                  </>
                                ) : (
                                  'Never weighed'
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* TABLE 2: NON-BULK STORE STOCK (PREPACK, CAKES, STICKS, BAKERY, SYRUPS) */}
                {showNonBulkSection && (
                  <div className={styles.card} style={{ overflowX: 'auto' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.92rem', marginBottom: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <span>
                        📦 Store Non-Bulk Stock — Prepack, Cakes, Sticks, Bakery &amp; Syrups
                        {invCategoryFilter !== 'all' ? ` (${invCategoryFilter})` : ''}
                      </span>
                      {isManager && (
                        <span style={{ fontSize: '0.84rem', color: '#67e8f9' }}>
                          Subtotal: {inr(shownNonBulkRows.reduce((s, r) => s + r.live_value, 0))}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginBottom: '0.65rem' }}>
                      Formula: <strong>Live Stock</strong> = Baseline + Inward (Deliveries) − Sold (Rista Sales By Items &amp; Waffle Recipes)
                    </div>
                    {shownNonBulkRows.length === 0 ? (
                      <div style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                        {nonBulkStock.length === 0
                          ? 'No non-bulk stock items loaded for this store yet. Run migration 048_br_store_nonbulk_stock.sql in Supabase to seed all Prepack, Cake, Stick, Bakery & Syrup items.'
                          : 'No matching non-bulk stock items.'}
                      </div>
                    ) : (
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th className={styles.stickyCol}>Item / Flavour</th>
                            <th>Category</th>
                            <th className={styles.alignRight}>Baseline</th>
                            <th className={styles.alignRight}>+Inward</th>
                            <th className={styles.alignRight}>−Sold (POS)</th>
                            <th className={styles.alignRight}>Live Stock</th>
                            {isManager && <th className={styles.alignRight}>TJUK Rate (Incl. GST)</th>}
                            {isManager && <th className={styles.alignRight}>Live Value</th>}
                            {canEdit && <th className={styles.alignCenter}>Action</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {shownNonBulkRows.map(nb => {
                            const isEditing = editingNonBulkId === nb.id;
                            const val = nb.live_value;
                            const meta = STOCK_CATEGORY_META[nb.category_group] || { icon: '📦', color: '#64748b' };
                            const rateUnitLabel =
                              nb.pack_size > 1
                                ? `/ ${nb.pack_size}${nb.unit}`
                                : nb.unit === 'pack'
                                  ? '/ pack'
                                  : `/ ${nb.unit}`;
                            return (
                              <tr key={nb.id}>
                                <td className={styles.stickyCol} style={{ fontWeight: 600 }}>
                                  {nb.item_name}
                                  {nb.flavour && nb.flavour.toLowerCase() !== nb.item_name.toLowerCase() && (
                                    <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{nb.flavour}</div>
                                  )}
                                </td>
                                <td>
                                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: meta.color }}>
                                    {meta.icon} {nb.category_group}
                                  </span>
                                  <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{nb.sub_category}</div>
                                </td>
                                <td className={styles.alignRight} style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                  {nb.quantity.toLocaleString('en-IN')} {nb.unit}
                                  <div style={{ fontSize: '0.68rem' }}>{shortDate(nb.baseline_date)}</div>
                                </td>
                                <td className={styles.alignRight} style={{ fontSize: '0.84rem', color: nb.inward_qty > 0 ? 'var(--success)' : 'var(--text-secondary)', fontWeight: nb.inward_qty > 0 ? 600 : 400 }}>
                                  {nb.inward_qty > 0 ? `+${nb.inward_qty.toLocaleString('en-IN')}` : '—'}
                                  {nb.outward_qty > 0 && (
                                    <div style={{ fontSize: '0.7rem', color: 'var(--warning)' }}>
                                      −{nb.outward_qty.toLocaleString('en-IN')} out
                                    </div>
                                  )}
                                </td>
                                <td className={styles.alignRight} style={{ fontSize: '0.84rem', color: nb.sold_qty > 0 ? '#f87171' : 'var(--text-secondary)', fontWeight: nb.sold_qty > 0 ? 600 : 400 }}>
                                  {nb.sold_qty > 0 ? `−${nb.sold_qty.toLocaleString('en-IN')}` : '—'}
                                </td>
                                <td className={styles.alignRight} style={{ fontWeight: 700 }}>
                                  {isEditing ? (
                                    <input
                                      type="number"
                                      min="0"
                                      step="any"
                                      className={styles.searchInput}
                                      style={{ width: 90, padding: '0.25rem 0.4rem', textAlign: 'right' }}
                                      value={editNonBulkQty}
                                      onChange={e => setEditNonBulkQty(e.target.value)}
                                    />
                                  ) : (
                                    <span style={{ color: nb.live_qty > 0 ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                                      {nb.live_qty.toLocaleString('en-IN')} {nb.unit}
                                    </span>
                                  )}
                                </td>
                                {isManager && (
                                  <td className={styles.alignRight} style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                                    {isEditing ? (
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        className={styles.searchInput}
                                        style={{ width: 90, padding: '0.25rem 0.4rem', textAlign: 'right' }}
                                        value={editNonBulkPrice}
                                        onChange={e => setEditNonBulkPrice(e.target.value)}
                                      />
                                    ) : (
                                      <>
                                        ₹{nb.tjuk_price.toLocaleString('en-IN', { maximumFractionDigits: 2 })}{' '}
                                        <span style={{ fontSize: '0.72rem' }}>{rateUnitLabel}</span>
                                      </>
                                    )}
                                  </td>
                                )}
                                {isManager && (
                                  <td className={styles.alignRight} style={{ fontWeight: 700, color: val > 0 ? 'var(--success)' : 'var(--text-secondary)' }}>
                                    {val > 0 ? inr(val) : '—'}
                                  </td>
                                )}
                                {canEdit && (
                                  <td className={styles.alignCenter}>
                                    {isEditing ? (
                                      <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'center' }}>
                                        <button
                                          type="button"
                                          className={styles.primaryButton}
                                          style={{ padding: '0.25rem 0.55rem', fontSize: '0.75rem' }}
                                          disabled={savingNonBulk}
                                          onClick={() => handleSaveNonBulkEdit(nb.id)}
                                        >
                                          {savingNonBulk ? '…' : 'Save'}
                                        </button>
                                        <button
                                          type="button"
                                          className={styles.secondaryButton}
                                          style={{ padding: '0.25rem 0.55rem', fontSize: '0.75rem' }}
                                          disabled={savingNonBulk}
                                          onClick={() => setEditingNonBulkId(null)}
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        className={styles.editCellBtn}
                                        onClick={() => {
                                          setEditingNonBulkId(nb.id);
                                          setEditNonBulkQty(String(nb.live_qty));
                                          setEditNonBulkPrice(String(nb.tjuk_price));
                                        }}
                                        title="Re-set physical count (updates baseline to today) or edit TJUK price"
                                      >
                                        ✏️ Edit
                                      </button>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        );
      })()}

      {/* SUPER ADMIN DOUBLE-VERIFICATION SESSION RESET MODAL */}
      {isSuperAdmin && isResettableDate && resetSessionModal && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(3px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem',
        }}>
          <div className={styles.card} style={{ width: '100%', maxWidth: 460, padding: '1.5rem', background: '#14151f', border: '1px solid rgba(239,68,68,0.5)', boxShadow: '0 12px 36px rgba(0,0,0,0.6)' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#f87171' }}>
              ⚠️ Reset {resetSessionModal.session === 'opening' ? 'Morning / Opening' : 'Closing'} Stock Weigh
            </h3>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-secondary)', margin: '0 0 1rem', lineHeight: 1.5 }}>
              This will permanently delete <strong>{resetSessionModal.count} flavour entries</strong> so the store can weigh again from scratch. Only today or yesterday can be reset.
            </p>

            <div style={{ padding: '0.75rem 0.9rem', borderRadius: '8px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)', marginBottom: '1rem', fontSize: '0.85rem', display: 'grid', gap: '0.3rem' }}>
              <div>Store: <strong>{store?.name}</strong></div>
              <div>Shift Date: <strong>{displayDate(date)} ({date === activeShiftDate ? 'Today' : 'Previous Day'})</strong></div>
              <div>Session: <strong>{resetSessionModal.session === 'opening' ? '🌅 Opening (Morning)' : '🌙 Closing'}</strong></div>
              <div>Entries to delete: <strong>{resetSessionModal.count}</strong></div>
            </div>

            {/* Verification 1: Checkbox */}
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.84rem', marginBottom: '0.85rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={resetSessionModal.checked}
                onChange={e => setResetSessionModal({ ...resetSessionModal, checked: e.target.checked })}
                style={{ marginTop: '0.15rem' }}
              />
              <span>
                I verified the store (<strong>{store?.name}</strong>), date (<strong>{shortDate(date)}</strong>), and session (<strong>{resetSessionModal.session}</strong>).
              </span>
            </label>

            {/* Verification 2: Type DELETE */}
            <div style={{ marginBottom: '1.25rem' }}>
              <label style={{ display: 'block', fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                Type <strong style={{ color: '#f87171' }}>DELETE</strong> to unlock confirmation:
              </label>
              <input
                type="text"
                className={styles.searchInput}
                style={{ width: '100%' }}
                placeholder="Type DELETE"
                value={resetSessionModal.confirmText}
                onChange={e => setResetSessionModal({ ...resetSessionModal, confirmText: e.target.value })}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setResetSessionModal(null)}
                disabled={deletingSession}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleResetSession}
                disabled={deletingSession || !resetSessionModal.checked || resetSessionModal.confirmText.trim().toUpperCase() !== 'DELETE'}
                style={{
                  padding: '0.55rem 1.15rem', borderRadius: '8px', border: 'none', fontWeight: 700, cursor: 'pointer',
                  background: !resetSessionModal.checked || resetSessionModal.confirmText.trim().toUpperCase() !== 'DELETE'
                    ? 'rgba(239,68,68,0.25)'
                    : '#dc2626',
                  color: '#fff',
                  opacity: !resetSessionModal.checked || resetSessionModal.confirmText.trim().toUpperCase() !== 'DELETE' ? 0.55 : 1,
                }}
              >
                {deletingSession ? 'Deleting…' : `Delete ${resetSessionModal.session === 'opening' ? 'Opening' : 'Closing'} Session`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EDIT MODAL FOR 1D / PERIOD SHIFT */}
      {canEdit && editModal && (() => {
        const isRC = editModal.flavour.toLowerCase().includes('roll cake');
        const isIr = editModal.flavour.toLowerCase().includes('iranian');
        const fullBoxG = isRC ? (isIr ? 637 : 900) : FULL_BOX_GRAMS;
        const tareG = isRC ? 310 : EMPTY_BOX_GRAMS;
        const maxGross = Math.max(MAX_OPEN_BOX_GROSS_GRAMS, fullBoxG + tareG + 500);
        const trackedSealed = isRC ? [] : bulkTubs.filter(t => t.item_id === editModal.item_id && t.status === 'sealed');
        const sealedCalc = isRC
          ? { sealedGrams: (Number(editModal.unopened_boxes) || 0) * fullBoxG, trackedCount: 0, untrackedCount: Number(editModal.unopened_boxes) || 0 }
          : computeSealedGrams(Number(editModal.unopened_boxes) || 0, trackedSealed, fullBoxG);
        const openNetPreview = editModal.open_box_gross > tareG ? editModal.open_box_gross - tareG : 0;
        const totalPreview = sealedCalc.sealedGrams + openNetPreview;
        return (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 999, padding: '1rem'
        }}>
          <div className={styles.card} style={{ width: '100%', maxWidth: 460, padding: '1.5rem', background: '#14151f', border: '1px solid var(--border-color)', boxShadow: '0 12px 36px rgba(0,0,0,0.6)' }}>
            <h3 style={{ margin: '0 0 0.5rem' }}>
              ✏️ Edit {editModal.session === 'opening' ? 'Opening' : 'Closing'} Count
            </h3>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', margin: '0 0 1rem' }}>
              Flavour: <strong>{editModal.flavour}</strong> · Date: <strong>{displayDate(editModal.count_date)}</strong>
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '1.25rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                  {isRC
                    ? `Unopened Sealed Boxes (${fullBoxG.toLocaleString('en-IN')} g each):`
                    : 'Unopened Sealed Bulks (Actual Weighed):'}
                </label>
                <input
                  type="number"
                  min="0"
                  className={styles.searchInput}
                  style={{ width: '100%' }}
                  value={editModal.unopened_boxes}
                  onChange={e => setEditModal({ ...editModal, unopened_boxes: parseInt(e.target.value.replace(/[^0-9]/g, ''), 10) || 0 })}
                  onWheel={e => e.currentTarget.blur()}
                  onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                />
                {!isRC && trackedSealed.length > 0 && (
                  <div style={{ fontSize: '0.76rem', color: '#9aa4ff', marginTop: '0.35rem' }}>
                    ❄️ Tracked freezer bulks:{' '}
                    {trackedSealed.map(t => `${Math.round(t.gross_grams)}g (${Math.round(t.net_grams)}g net)`).join(' + ')}
                    {' = '}<strong>{sealedCalc.sealedGrams.toLocaleString('en-IN')} g net</strong>
                  </div>
                )}
                {!isRC && trackedSealed.length === 0 && (Number(editModal.unopened_boxes) || 0) > 0 && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.3rem' }}>
                    No weighed freezer bulks logged for this flavour yet (using {FULL_BOX_GRAMS.toLocaleString('en-IN')} g fallback).
                  </div>
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                  Open Box on Scale (Scale Gross Weight):
                </label>
                <input
                  type="number"
                  min="0"
                  max={maxGross}
                  className={styles.searchInput}
                  style={{ width: '100%' }}
                  value={editModal.open_box_gross}
                  onChange={e => setEditModal({ ...editModal, open_box_gross: parseInt(e.target.value.replace(/[^0-9]/g, ''), 10) || 0 })}
                  onWheel={e => e.currentTarget.blur()}
                  onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                />
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem', display: 'block' }}>
                  Empty {isRC ? 'tray tare of 310 g' : `box tare of ${EMPTY_BOX_GRAMS} g`} is deducted automatically (max {maxGross} g).
                </span>
              </div>

              <div style={{ padding: '0.6rem 0.8rem', borderRadius: '8px', background: 'rgba(95,107,255,0.1)', border: '1px solid rgba(95,107,255,0.28)', fontSize: '0.82rem' }}>
                Total Net: <strong>{totalPreview.toLocaleString('en-IN')} g ({(totalPreview / 1000).toFixed(2)} kg)</strong>
                <span style={{ color: 'var(--text-secondary)', marginLeft: '0.45rem' }}>
                  ({sealedCalc.sealedGrams.toLocaleString('en-IN')} g sealed + {openNetPreview.toLocaleString('en-IN')} g open)
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setEditModal(null)}
                disabled={savingEdit}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                onClick={handleSaveEdit}
                disabled={savingEdit}
              >
                {savingEdit ? 'Saving…' : 'Save Correction'}
              </button>
            </div>
          </div>
        </div>
        );
      })()}
    </div>
  );
}
