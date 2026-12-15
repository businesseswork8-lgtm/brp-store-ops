'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { istDate, addDays, displayDate } from '@/lib/dates';
import {
  parseRistaPOSFile,
  branchFromFileName,
  SalesSummary,
  SalesItem,
} from '@/lib/services/rista-parser';
import { BR_BRAND_ID, isRollCakeItem } from '@/lib/br';
import {
  PANCAKES_BRAND_ID,
  PancakeMenuRecipe,
  PancakeReportRow,
} from '@/lib/pancakes';
import { matchWaffleRecipe } from '@/lib/stock/waffle-recipes';
import {
  NonBulkLiveRow,
  NonBulkMovement,
  NonBulkStockItem,
  RistaSaleRow,
  STOCK_CATEGORY_META,
  computeLiveNonBulkStock,
  computeNonBulkValue,
  matchRistaLineToNonBulk,
} from '@/lib/stock/br-nonbulk';
import {
  BulkTub,
  computeSealedGrams,
  EMPTY_BOX_GRAMS,
  FULL_BOX_GRAMS,
  MAX_SEALED_BOX_GROSS_GRAMS,
  parseScaleGrossGrams,
} from '@/lib/icecream';

type StoreOption = {
  id: string;
  name: string;
  brand_id: string;
  brand_name: string;
  rista_branch_name: string | null;
};

type CashBaseline = {
  openingCash: number | null;
  openingSource: 'today_morning' | 'prev_evening' | 'none';
  openingDate: string | null;
  expenses: number;
  bankDeposits: number;
  existingPosCash: number | null;
  existingNetSales: number | null;
};

type StockAuditRow = {
  itemId: string;
  name: string;
  rangeName?: string;
  isRollCake?: boolean;
  tareGrams?: number;
  fullBoxGrams?: number;
  unit: string;
  baselineQty: number | null;
  baselineDate: string | null;
  baselineSession?: string | null;
  deliveries: number;
  prepIn?: number;
  prepOut?: number;
  wastage: number;
  soldConsumption: number;
  replacementAdj: number;
  expectedQty: number | null;
  actualQty: string;
  // BR-specific bulk breakdown
  trackedSealedTubs?: BulkTub[];
  activeOpenTub?: BulkTub | null;
  actualSealedWeights?: string[]; // machine (gross) weights of sealed boxes weighed in freezer
  actualOpenGross?: string;       // machine (gross) weight of open box on scale
};

type ReplacementEntry = {
  id: string;
  returnedItem: string;
  givenItemId: string;
  givenItemName: string;
  givenQty: number;
  reason: string;
};

type PancakeSalesMapEntry = {
  sales_key: string;
  recipe_id: string | null;
  ignored: boolean;
};

function matchPancakeRistaItem(
  sold: SalesItem,
  recipes: PancakeMenuRecipe[],
  salesMap: Record<string, PancakeSalesMapEntry>
): { recipe: PancakeMenuRecipe | null; ignored: boolean } {
  const sk = `${sold.item_name.trim().toLowerCase()}|${(sold.variant || '').trim().toLowerCase()}`;
  const catLower = (sold.category || '').toLowerCase();
  const saved = salesMap[sk];
  if (saved?.ignored) return { recipe: null, ignored: true };
  if (saved?.recipe_id) {
    const rec = recipes.find(r => r.id === saved.recipe_id) || null;
    if (rec) return { recipe: rec, ignored: false };
  }
  if (sk.includes('nutella pastry') || sk.includes('nutella cake')) {
    return { recipe: null, ignored: true };
  }
  const candidates = recipes
    .filter(r => {
      if (!r.is_active) return false;
      if (r.product_type === 'Pancake') {
        const is12 = /12\s*p/i.test(sk);
        const is6 = /6\s*p/i.test(sk);
        if (r.serving_size === '12 Pc' && !is12) return false;
        if (r.serving_size === '6 Pc' && !is6) return false;
        if (!sk.includes('pancake') && !catLower.includes('pancake')) return false;
      } else if (r.product_type === 'Waffle') {
        if (!sk.includes('waffle')) return false;
      } else if (r.product_type === 'French Crepe') {
        if (!sk.includes('crepe') && !catLower.includes('crepe')) return false;
      }
      const pName = r.product_name.toLowerCase();
      if (sk.includes(pName)) return true;
      const kws = (r.match_words || '')
        .split(',')
        .map(k => k.trim().toLowerCase())
        .filter(Boolean);
      return kws.some(kw => sk.includes(kw));
    })
    .sort((a, b) => b.product_name.length - a.product_name.length);
  return { recipe: candidates[0] || null, ignored: false };
}

const DENOMS = [500, 200, 100, 50, 20, 10] as const;
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

// Exclude disposables/packaging from the live sellable fridge audit
const DISPOSABLE_KEYWORDS = [
  'cup',
  'lid',
  'spoon',
  'napkin',
  'bag',
  'box',
  'plate',
  'kitchen roll',
  'tissue',
  'straw',
  't-shirt',
  'cap ',
];

function isDisposable(name: string): boolean {
  const lower = name.toLowerCase();
  return DISPOSABLE_KEYWORDS.some(kw => lower.includes(kw));
}

export default function LiveStoreAuditPage() {
  const [supabase] = useState(() => createClient());
  const [authChecked, setAuthChecked] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);

  const [stores, setStores] = useState<StoreOption[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  const [auditDate, setAuditDate] = useState<string>(istDate());
  const [loading, setLoading] = useState(false);

  // Cash state
  const [cashBase, setCashBase] = useState<CashBaseline>({
    openingCash: null,
    openingSource: 'none',
    openingDate: null,
    expenses: 0,
    bankDeposits: 0,
    existingPosCash: null,
    existingNetSales: null,
  });
  const [denomCounts, setDenomCounts] = useState<Record<number, string>>({});
  const [coinsAmount, setCoinsAmount] = useState<string>('');
  const [manualActualCash, setManualActualCash] = useState<string>('');

  // Uploaded mid-day Rista files (in-memory, non-destructive)
  const [uploadedSummary, setUploadedSummary] = useState<{
    fileName: string;
    branch: string | null;
    summary: SalesSummary;
  } | null>(null);
  const [uploadedItems, setUploadedItems] = useState<{
    fileName: string;
    branch: string | null;
    items: SalesItem[];
  } | null>(null);
  const [uploadWarning, setUploadWarning] = useState<string | null>(null);

  // Stock state
  const [stockRows, setStockRows] = useState<StockAuditRow[]>([]);
  const [unmappedSkus, setUnmappedSkus] = useState<Array<{ name: string; qty: number }>>([]);
  const [stockSearch, setStockSearch] = useState('');
  const [savingAuditBulks, setSavingAuditBulks] = useState(false);
  const [alsoSaveClosing, setAlsoSaveClosing] = useState(true);
  const [auditSaveMsg, setAuditSaveMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // BR Non-Bulk Stock Audit state (Prepack, Cakes, Sticks & Bars, Bakery & Waffles, Syrups & Spreads)
  const [brNonBulkBase, setBrNonBulkBase] = useState<NonBulkStockItem[]>([]);
  const [brNonBulkRows, setBrNonBulkRows] = useState<NonBulkLiveRow[]>([]);
  const [brNonBulkActual, setBrNonBulkActual] = useState<Record<string, string>>({});
  const [brNonBulkCat, setBrNonBulkCat] = useState<string>('All');
  const [brNonBulkSearch, setBrNonBulkSearch] = useState('');
  const [savingNonBulkAudit, setSavingNonBulkAudit] = useState(false);
  const [nonBulkSaveMsg, setNonBulkSaveMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // 99 Pancakes menu recipes & saved sales mappings (for mid-day Rista CSV deduction)
  const [pancakeRecipes, setPancakeRecipes] = useState<PancakeMenuRecipe[]>([]);
  const [pancakeSalesMap, setPancakeSalesMap] = useState<Record<string, PancakeSalesMapEntry>>({});

  // Customer Replacement / Unbilled Comp log
  const [replacements, setReplacements] = useState<ReplacementEntry[]>([]);
  const [repReturned, setRepReturned] = useState('');
  const [repGivenId, setRepGivenId] = useState('');
  const [repGivenQty, setRepGivenQty] = useState('1');
  const [repReason, setRepReason] = useState('');

  // Company Auditor Compliance Checklist
  const [checks, setChecks] = useState({
    dateTagsOk: true,
    noExpiredItems: true,
    freezerTempOk: true,
    fifoFollowed: true,
  });
  const [auditRemarks, setAuditRemarks] = useState('');
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Check Super Admin role & load stores
  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setAuthChecked(true);
        return;
      }
      const { data: prof } = await supabase
        .from('profiles')
        .select('role, can_edit, store_access')
        .eq('id', user.id)
        .maybeSingle();

      const ok = prof?.role === 'super_admin' || (prof?.role === 'admin' && Boolean(prof?.can_edit));
      setIsSuperAdmin(ok);
      setAuthChecked(true);
      if (!ok) return;

      let query = supabase
        .from('stores')
        .select('id, name, brand_id, rista_branch_name, brands(name)')
        .eq('is_active', true)
        .order('name');
      if (prof?.role === 'admin' && Array.isArray(prof.store_access) && prof.store_access.length > 0) {
        query = query.in('id', prof.store_access);
      }
      const { data } = await query;
      const list: StoreOption[] = (data || []).map((s: Record<string, unknown>) => ({
        id: String(s.id),
        name: String(s.name),
        brand_id: String(s.brand_id),
        brand_name: (s.brands as { name?: string } | null)?.name || '',
        rista_branch_name: s.rista_branch_name ? String(s.rista_branch_name) : null,
      }));
      setStores(list);
      if (list.length > 0) setSelectedStoreId(list[0].id);
    };
    init();
  }, [supabase]);

  const selectedStore = useMemo(
    () => stores.find(s => s.id === selectedStoreId) || null,
    [stores, selectedStoreId]
  );

  // Fetch store baseline (cash + stock)
  const loadStoreBaseline = useCallback(async () => {
    if (!selectedStore) return;
    setLoading(true);
    try {
      const prevDate = addDays(auditDate, -1);
      const lookbackDate = addDays(auditDate, -60);

      const isBR = selectedStore.brand_id === BR_BRAND_ID;
      const isPancakes = selectedStore.brand_id === PANCAKES_BRAND_ID;

      const [
        { data: todayCash },
        { data: prevCash },
        { data: cashTxs },
        { data: existingSales },
      ] = await Promise.all([
        supabase
          .from('daily_cash_tally')
          .select('tally_type, total_amount')
          .eq('store_id', selectedStore.id)
          .eq('entry_date', auditDate),
        supabase
          .from('daily_cash_tally')
          .select('tally_type, total_amount, entry_date')
          .eq('store_id', selectedStore.id)
          .eq('entry_date', prevDate)
          .eq('tally_type', 'evening')
          .maybeSingle(),
        supabase
          .from('daily_cash_transactions')
          .select('tx_type, amount')
          .eq('store_id', selectedStore.id)
          .eq('entry_date', auditDate),
        supabase
          .from('daily_sales_summary')
          .select('cash_amount, net_sales')
          .eq('store_id', selectedStore.id)
          .eq('entry_date', auditDate)
          .maybeSingle(),
      ]);

      const morning = todayCash?.find(c => c.tally_type === 'morning');
      let openingCash: number | null = null;
      let openingSource: CashBaseline['openingSource'] = 'none';
      let openingDate: string | null = null;

      if (morning) {
        openingCash = Number(morning.total_amount);
        openingSource = 'today_morning';
        openingDate = auditDate;
      } else if (prevCash) {
        openingCash = Number(prevCash.total_amount);
        openingSource = 'prev_evening';
        openingDate = prevDate;
      }

      const expenses = (cashTxs || [])
        .filter(t => t.tx_type === 'expense')
        .reduce((s, t) => s + Number(t.amount || 0), 0);
      const bankDeposits = (cashTxs || [])
        .filter(t => t.tx_type === 'bank_deposit')
        .reduce((s, t) => s + Number(t.amount || 0), 0);

      setCashBase({
        openingCash,
        openingSource,
        openingDate,
        expenses,
        bankDeposits,
        existingPosCash: existingSales?.cash_amount != null ? Number(existingSales.cash_amount) : null,
        existingNetSales: existingSales?.net_sales != null ? Number(existingSales.net_sales) : null,
      });

      if (isBR) {
        // Baskin Robbins live audit: load flavours, br_flavour_counts, purchase_orders, daily_wastage_log, br_bulk_tubs, existing sales, AND non-bulk stock/movements
        const [
          { data: flvItems },
          { data: brCounts },
          { data: brDeliveries },
          { data: brWastage },
          { data: brTubs },
          { data: brSales },
          { data: nbStockRows },
          { data: nbMovRows },
        ] = await Promise.all([
          supabase
            .from('items')
            .select('id, name, tare_grams, full_box_grams, item_categories!inner(brand_id, is_flavour, name, sort_order)')
            .eq('is_active', true)
            .eq('item_categories.brand_id', selectedStore.brand_id)
            .eq('item_categories.is_flavour', true)
            .order('name'),
          supabase
            .from('br_flavour_counts')
            .select('item_id, count_date, session, unopened_boxes, sealed_grams, open_box_gross, grams')
            .eq('store_id', selectedStore.id)
            .gte('count_date', prevDate)
            .lte('count_date', auditDate),
          supabase
            .from('purchase_orders')
            .select('item_id, entry_date, quantity, movement')
            .eq('store_id', selectedStore.id)
            .eq('entry_date', auditDate),
          supabase
            .from('daily_wastage_log')
            .select('item_id, entry_date, quantity_wasted')
            .eq('store_id', selectedStore.id)
            .eq('entry_date', auditDate),
          supabase
            .from('br_bulk_tubs')
            .select('*')
            .eq('store_id', selectedStore.id)
            .in('status', ['sealed', 'open'])
            .order('received_date', { ascending: true })
            .order('created_at', { ascending: true }),
          supabase.rpc('br_sales_lines', { p_store_id: selectedStore.id, p_from: auditDate, p_to: auditDate }),
          supabase
            .from('br_nonbulk_stock')
            .select('*')
            .eq('store_id', selectedStore.id)
            .order('sort_order', { ascending: true })
            .order('item_name', { ascending: true }),
          supabase
            .from('br_nonbulk_movements')
            .select('id, store_id, nonbulk_item_id, entry_date, movement, quantity, po_reference, staff_member_id, created_at')
            .eq('store_id', selectedStore.id)
            .lte('entry_date', auditDate)
            .order('entry_date', { ascending: true })
            .limit(5000),
        ]);

        // Baseline: prefer today's opening, fallback to yesterday's closing
        const baselineMap: Record<string, { qty: number; date: string; session: string }> = {};
        (brCounts || []).forEach(c => {
          if (c.count_date === auditDate && c.session === 'opening') {
            baselineMap[c.item_id] = { qty: Number(c.grams || 0), date: c.count_date, session: 'opening' };
          } else if (c.count_date === prevDate && c.session === 'closing' && !baselineMap[c.item_id]) {
            baselineMap[c.item_id] = { qty: Number(c.grams || 0), date: c.count_date, session: 'prev closing' };
          }
        });

        const delivByItem: Record<string, number> = {};
        (brDeliveries || []).forEach(d => {
          const sign = d.movement === 'transfer_out' ? -1 : 1;
          delivByItem[d.item_id] = (delivByItem[d.item_id] || 0) + sign * Number(d.quantity || 0);
        });

        const wasteByItem: Record<string, number> = {};
        (brWastage || []).forEach(w => {
          wasteByItem[w.item_id] = (wasteByItem[w.item_id] || 0) + Number(w.quantity_wasted || 0);
        });

        const soldByItem: Record<string, number> = {};
        ((brSales || []) as Array<{ item_id: string | null; grams: number }>).forEach(s => {
          if (s.item_id) {
            soldByItem[s.item_id] = (soldByItem[s.item_id] || 0) + Number(s.grams || 0);
          }
        });

        const sealedByItem: Record<string, BulkTub[]> = {};
        const openByItem: Record<string, BulkTub> = {};
        ((brTubs || []) as unknown as BulkTub[]).forEach(t => {
          if (t.status === 'sealed') {
            if (!sealedByItem[t.item_id]) sealedByItem[t.item_id] = [];
            sealedByItem[t.item_id].push(t);
          } else if (t.status === 'open') {
            openByItem[t.item_id] = t;
          }
        });

        const sortedFlvs = ((flvItems || []) as unknown as Array<{
          id: string;
          name: string;
          tare_grams: number;
          full_box_grams: number | null;
          item_categories: { name: string; sort_order: number };
        }>).sort((a, b) => a.item_categories.sort_order - b.item_categories.sort_order || a.name.localeCompare(b.name));

        const rows: StockAuditRow[] = sortedFlvs.map(it => {
          const isRC = isRollCakeItem(it.name, it.item_categories.name);
          const tare = Number(it.tare_grams) > 0 ? Number(it.tare_grams) : (isRC ? 310 : EMPTY_BOX_GRAMS);
          const fullBox = Number(it.full_box_grams) > 0 ? Number(it.full_box_grams) : (isRC ? (it.name.toLowerCase().includes('iranian') ? 637 : 900) : FULL_BOX_GRAMS);
          const base = baselineMap[it.id] || null;
          const deliv = Math.round(delivByItem[it.id] || 0);
          const waste = Math.round(wasteByItem[it.id] || 0);
          const sold = Math.round(soldByItem[it.id] || 0);
          const expected = base ? Math.round(base.qty + deliv - waste - sold) : null;
          const sealedTubs = isRC ? [] : (sealedByItem[it.id] || []);
          return {
            itemId: it.id,
            name: it.name,
            rangeName: it.item_categories.name,
            isRollCake: isRC,
            tareGrams: tare,
            fullBoxGrams: fullBox,
            unit: 'g',
            baselineQty: base ? Math.round(base.qty) : null,
            baselineDate: base ? base.date : null,
            baselineSession: base ? base.session : null,
            deliveries: deliv,
            wastage: waste,
            soldConsumption: sold,
            replacementAdj: 0,
            expectedQty: expected,
            actualQty: '',
            trackedSealedTubs: sealedTubs,
            activeOpenTub: isRC ? null : (openByItem[it.id] || null),
            actualSealedWeights: sealedTubs.map(t => String(Math.round(t.gross_grams))),
            actualOpenGross: '',
          };
        });

        setStockRows(rows);
        if (rows.length > 0 && !repGivenId) setRepGivenId(rows[0].itemId);
        setUnmappedSkus([]);

        // Compute live expected non-bulk stock up to auditDate
        const normalizedNB: NonBulkStockItem[] = ((nbStockRows || []) as unknown as NonBulkStockItem[]).map(r => ({
          ...r,
          pack_size: Number(r.pack_size) || 1,
          quantity: Number(r.quantity) || 0,
          baseline_date: r.baseline_date || '2026-12-06',
          tjuk_price: Number(r.tjuk_price) || 0,
        }));
        let nbSalesRows: RistaSaleRow[] = [];
        if (normalizedNB.length > 0) {
          const minBaseDate = normalizedNB.reduce(
            (min, r) => (r.baseline_date < min ? r.baseline_date : min),
            normalizedNB[0].baseline_date
          );
          const { data: salesSinceBase } = await supabase
            .from('daily_sales_items')
            .select('item_name, variant, category, quantity_sold, daily_sales_summary!inner(store_id, entry_date)')
            .eq('daily_sales_summary.store_id', selectedStore.id)
            .gt('daily_sales_summary.entry_date', minBaseDate)
            .lte('daily_sales_summary.entry_date', auditDate)
            .limit(10000);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          nbSalesRows = ((salesSinceBase || []) as any[]).map(row => ({
            entry_date: row.daily_sales_summary?.entry_date || '',
            item_name: row.item_name || '',
            variant: row.variant || '',
            category: row.category || '',
            quantity_sold: Number(row.quantity_sold) || 0,
          }));
        }
        setBrNonBulkBase(normalizedNB);
        setBrNonBulkRows(
          computeLiveNonBulkStock({
            items: normalizedNB,
            movements: (nbMovRows || []) as unknown as NonBulkMovement[],
            salesRows: nbSalesRows,
          })
        );
        setBrNonBulkActual({});
        setNonBulkSaveMsg(null);
        setPancakeRecipes([]);
        setPancakeSalesMap({});
      } else if (isPancakes) {
        setBrNonBulkBase([]);
        setBrNonBulkRows([]);
        setBrNonBulkActual({});
        const [
          { data: repData },
          { data: recipeRows },
          { data: mapRows },
        ] = await Promise.all([
          supabase.rpc('pancake_period_report', {
            p_store_id: selectedStore.id,
            p_from: auditDate,
            p_to: auditDate,
          }),
          supabase
            .from('pancake_menu_recipes')
            .select('id, brand_id, product_type, product_name, serving_size, match_words, ingredients, is_active')
            .eq('brand_id', selectedStore.brand_id)
            .eq('is_active', true),
          supabase
            .from('pancake_sales_map')
            .select('sales_key, recipe_id, ignored')
            .eq('brand_id', selectedStore.brand_id),
        ]);

        const rows: StockAuditRow[] = ((repData || []) as PancakeReportRow[]).map(r => {
          const unit = r.uom === 'ml' ? 'ml' : r.uom === 'pieces' ? 'pcs' : 'g';
          return {
            itemId: r.item_id,
            name: r.item_name,
            rangeName: r.category_name,
            unit,
            baselineQty: r.opening !== null ? Number(r.opening) : null,
            baselineDate: r.opening_date,
            deliveries: Number(r.received || 0),
            prepIn: Number(r.prep_in || 0),
            prepOut: Number(r.prep_out || 0),
            wastage: Number(r.wasted || 0),
            soldConsumption: Number(r.sold || 0),
            replacementAdj: 0,
            expectedQty: r.expected_closing !== null ? Number(r.expected_closing) : null,
            actualQty: r.closing !== null ? String(Number(r.closing)) : '',
          };
        });

        const parsedRecipes: PancakeMenuRecipe[] = ((recipeRows || []) as unknown as PancakeMenuRecipe[]).map(r => ({
          ...r,
          ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
        }));
        const mapObj: Record<string, PancakeSalesMapEntry> = {};
        ((mapRows || []) as unknown as PancakeSalesMapEntry[]).forEach(m => {
          mapObj[m.sales_key] = m;
        });

        setPancakeRecipes(parsedRecipes);
        setPancakeSalesMap(mapObj);
        setStockRows(rows);
        if (rows.length > 0 && !repGivenId) setRepGivenId(rows[0].itemId);
        setUnmappedSkus([]);
      } else {
        setBrNonBulkBase([]);
        setBrNonBulkRows([]);
        setBrNonBulkActual({});
        setPancakeRecipes([]);
        setPancakeSalesMap({});
        const [{ data: items }, { data: counts }, { data: deliveries }, { data: wastage }] = await Promise.all([
          supabase
            .from('items')
            .select('id, name, uom, item_categories!inner(brand_id)')
            .eq('is_active', true)
            .eq('item_categories.brand_id', selectedStore.brand_id)
            .order('name'),
          supabase
            .from('stock_counts')
            .select('item_id, count_date, quantity')
            .eq('store_id', selectedStore.id)
            .lte('count_date', auditDate)
            .gte('count_date', lookbackDate)
            .order('count_date', { ascending: false })
            .limit(5000),
          supabase
            .from('purchase_orders')
            .select('item_id, entry_date, quantity, movement')
            .eq('store_id', selectedStore.id)
            .gte('entry_date', lookbackDate)
            .lte('entry_date', auditDate),
          supabase
            .from('daily_wastage_log')
            .select('item_id, entry_date, quantity_wasted')
            .eq('store_id', selectedStore.id)
            .gte('entry_date', lookbackDate)
            .lte('entry_date', auditDate),
        ]);

        const latestCount: Record<string, { qty: number; date: string }> = {};
        (counts || []).forEach(c => {
          if (!latestCount[c.item_id]) {
            latestCount[c.item_id] = { qty: Number(c.quantity || 0), date: c.count_date };
          }
        });

        const delivByItem: Record<string, number> = {};
        (deliveries || []).forEach(d => {
          const baseDate = latestCount[d.item_id]?.date;
          if (!baseDate || d.entry_date > baseDate) {
            const sign = d.movement === 'transfer_out' ? -1 : 1;
            delivByItem[d.item_id] = (delivByItem[d.item_id] || 0) + sign * Number(d.quantity || 0);
          }
        });

        const wasteByItem: Record<string, number> = {};
        (wastage || []).forEach(w => {
          const baseDate = latestCount[w.item_id]?.date;
          if (!baseDate || w.entry_date > baseDate) {
            wasteByItem[w.item_id] = (wasteByItem[w.item_id] || 0) + Number(w.quantity_wasted || 0);
          }
        });

        // Filter out disposables (cups, napkins, spoons, bags, etc.)
        const sellableItems = (items || []).filter(
          (it: Record<string, unknown>) => !isDisposable(String(it.name))
        );

        const rows: StockAuditRow[] = sellableItems.map((it: Record<string, unknown>) => {
          const id = String(it.id);
          const base = latestCount[id] || null;
          const deliv = delivByItem[id] || 0;
          const waste = wasteByItem[id] || 0;
          const expected = base ? base.qty + deliv - waste : null;
          return {
            itemId: id,
            name: String(it.name),
            unit: String(it.uom || ''),
            baselineQty: base ? base.qty : null,
            baselineDate: base ? base.date : null,
            deliveries: deliv,
            wastage: waste,
            soldConsumption: 0,
            replacementAdj: 0,
            expectedQty: expected,
            actualQty: '',
          };
        });

        setStockRows(rows);
        if (rows.length > 0 && !repGivenId) setRepGivenId(rows[0].itemId);
        setUnmappedSkus([]);
      }
    } finally {
      setLoading(false);
    }
  }, [supabase, selectedStore, auditDate, repGivenId]);

  useEffect(() => {
    loadStoreBaseline();
  }, [loadStoreBaseline]);

  // Handle Rista CSV upload (in-memory)
  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadWarning(null);

    for (const file of Array.from(files)) {
      const buf = await file.arrayBuffer();
      const parsed = parseRistaPOSFile(buf, file.name);
      const branch = parsed.branch || branchFromFileName(file.name);

      if (
        selectedStore?.rista_branch_name &&
        branch &&
        branch.toLowerCase() !== selectedStore.rista_branch_name.toLowerCase()
      ) {
        setUploadWarning(
          `Branch mismatch: "${file.name}" looks like "${branch}", but selected store is "${selectedStore.name}" (${selectedStore.rista_branch_name}).`
        );
      }

      if (parsed.kind === 'summary') {
        setUploadedSummary({ fileName: file.name, branch, summary: parsed.summary });
      } else if (parsed.kind === 'items') {
        setUploadedItems({ fileName: file.name, branch, items: parsed.items });
      }
    }
  };

  // Recompute expected stock whenever uploadedItems or replacements change
  useEffect(() => {
    const unmapped: Array<{ name: string; qty: number }> = [];
    const consumptionByItem: Record<string, number> = {};

    if (uploadedItems) {
      const isPancakes = selectedStore?.brand_id === PANCAKES_BRAND_ID;
      uploadedItems.items.forEach(sold => {
        if (isPancakes) {
          if ((sold.item_type || '').toLowerCase() === 'option') return;
          const { recipe, ignored } = matchPancakeRistaItem(sold, pancakeRecipes, pancakeSalesMap);
          if (ignored) return;
          if (recipe) {
            recipe.ingredients.forEach(ing => {
              const match = stockRows.find(
                r =>
                  (ing.item_id && r.itemId === ing.item_id) ||
                  r.name.trim().toLowerCase() === (ing.item_name || '').trim().toLowerCase()
              );
              if (match) {
                consumptionByItem[match.itemId] =
                  (consumptionByItem[match.itemId] || 0) + Number(ing.grams || 0) * sold.quantity_sold;
              }
            });
            return;
          }
          if (sold.quantity_sold > 0) {
            unmapped.push({
              name: sold.variant ? `${sold.item_name} (${sold.variant})` : sold.item_name,
              qty: sold.quantity_sold,
            });
          }
          return;
        }

        const waffleIngs = matchWaffleRecipe(sold.item_name, sold.variant);
        if (waffleIngs) {
          waffleIngs.forEach(ing => {
            const match = stockRows.find(r =>
              r.name.trim().toLowerCase().includes(ing.itemNameMatch.toLowerCase())
            );
            if (match) {
              consumptionByItem[match.itemId] =
                (consumptionByItem[match.itemId] || 0) + ing.qtyPerUnit * sold.quantity_sold;
            }
          });
          return;
        }

        const soldName = sold.item_name.trim().toLowerCase();
        const match = stockRows.find(
          r => r.name.trim().toLowerCase() === soldName || soldName.includes(r.name.trim().toLowerCase())
        );
        if (match) {
          consumptionByItem[match.itemId] = (consumptionByItem[match.itemId] || 0) + sold.quantity_sold;
        } else if (
          brNonBulkBase.length > 0 &&
          matchRistaLineToNonBulk(
            {
              entry_date: auditDate,
              item_name: sold.item_name,
              variant: sold.variant,
              category: sold.category,
              quantity_sold: sold.quantity_sold,
            },
            brNonBulkBase
          ).length > 0
        ) {
          // Handled by liveNonBulkAuditRows
        } else if (sold.quantity_sold > 0) {
          unmapped.push({ name: sold.item_name, qty: sold.quantity_sold });
        }
      });
    }

    const repByItem: Record<string, number> = {};
    replacements.forEach(rep => {
      repByItem[rep.givenItemId] = (repByItem[rep.givenItemId] || 0) + rep.givenQty;
    });

    setStockRows(prev =>
      prev.map(r => {
        const sold = uploadedItems ? Math.round((consumptionByItem[r.itemId] || 0) * 10) / 10 : r.soldConsumption;
        const rep = repByItem[r.itemId] || 0;
        const expected =
          r.baselineQty !== null
            ? Math.round(
                (r.baselineQty + r.deliveries + (r.prepIn || 0) - (r.prepOut || 0) - r.wastage - sold - rep) * 10
              ) / 10
            : null;
        return { ...r, soldConsumption: sold, replacementAdj: rep, expectedQty: expected };
      })
    );
    if (uploadedItems) setUnmappedSkus(unmapped);
  }, [uploadedItems, replacements, pancakeRecipes, pancakeSalesMap]); // eslint-disable-line react-hooks/exhaustive-deps

  const addReplacement = () => {
    if (!repReturned.trim() || !repGivenId) return;
    const item = stockRows.find(r => r.itemId === repGivenId);
    if (!item) return;
    setReplacements(prev => [
      ...prev,
      {
        id: `${Date.now()}`,
        returnedItem: repReturned.trim(),
        givenItemId: repGivenId,
        givenItemName: item.name,
        givenQty: Number(repGivenQty) || 1,
        reason: repReason.trim() || 'Customer replacement (unbilled)',
      },
    ]);
    setRepReturned('');
    setRepGivenQty('1');
    setRepReason('');
  };

  // Save weighed sealed freezer bulks (and optionally tonight's Closing Weigh) for BR Live Audit
  const saveBRFreezerBulks = async () => {
    if (!selectedStore || selectedStore.brand_id !== BR_BRAND_ID) return;
    setSavingAuditBulks(true);
    setAuditSaveMsg(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      const iceCreamRows = stockRows.filter(r => !r.isRollCake);
      const tubInserts: Array<Record<string, unknown>> = [];
      const itemIdsToReset: string[] = [];
      const closingUpserts: Array<Record<string, unknown>> = [];

      for (const r of iceCreamRows) {
        const tare = r.tareGrams || EMPTY_BOX_GRAMS;
        const rawSealed = (r.actualSealedWeights || []).map(w => w.trim()).filter(Boolean);
        const parsedSealed: Array<{ gross: number; net: number }> = [];

        for (let idx = 0; idx < rawSealed.length; idx++) {
          const g = parseScaleGrossGrams(rawSealed[idx], true);
          if (g === null || g <= tare || g > MAX_SEALED_BOX_GROSS_GRAMS) {
            throw new Error(`${r.name} sealed box #${idx + 1}: enter valid machine weight (${tare + 1}–${MAX_SEALED_BOX_GROSS_GRAMS} g)`);
          }
          parsedSealed.push({ gross: g, net: g - tare });
        }

        const hadTracked = (r.trackedSealedTubs || []).length > 0;
        const hasOpenInput = Boolean((r.actualOpenGross || '').trim());

        // Only reset/seed sealed tubs for flavours that either had sealed weights entered or already had tracked tubs edited
        if (parsedSealed.length > 0 || hadTracked) {
          itemIdsToReset.push(r.itemId);
          for (const b of parsedSealed) {
            tubInserts.push({
              store_id: selectedStore.id,
              item_id: r.itemId,
              purchase_order_id: null,
              source: 'audit_baseline',
              received_date: auditDate,
              gross_grams: b.gross,
              tare_grams: tare,
              net_grams: b.net,
              standard_grams: FULL_BOX_GRAMS,
              fill_variance_grams: b.net - FULL_BOX_GRAMS,
              status: 'sealed',
              submitted_by_profile_id: user.id,
              notes: `Live Audit baseline (${auditDate})`,
            });
          }
        }

        if (alsoSaveClosing && (parsedSealed.length > 0 || hasOpenInput)) {
          const openGross = hasOpenInput ? (parseScaleGrossGrams(r.actualOpenGross || '', true) || 0) : 0;
          const openNet = openGross > tare ? openGross - tare : 0;
          const sealedNet = parsedSealed.reduce((s, b) => s + b.net, 0);
          closingUpserts.push({
            store_id: selectedStore.id,
            item_id: r.itemId,
            count_date: auditDate,
            session: 'closing',
            unopened_boxes: parsedSealed.length,
            sealed_grams: sealedNet,
            open_box_gross: openGross,
            grams: sealedNet + openNet,
            submitted_by_profile_id: user.id,
            updated_at: new Date().toISOString(),
          });
        }
      }

      if (itemIdsToReset.length === 0 && closingUpserts.length === 0) {
        setAuditSaveMsg({ text: 'Enter at least one sealed box or open box weight before saving.', type: 'error' });
        setSavingAuditBulks(false);
        return;
      }

      // Replace currently sealed rows for those items with the freshly weighed audit baseline
      if (itemIdsToReset.length > 0) {
        const { error: delErr } = await supabase
          .from('br_bulk_tubs')
          .delete()
          .eq('store_id', selectedStore.id)
          .eq('status', 'sealed')
          .in('item_id', itemIdsToReset);
        if (delErr) throw delErr;
      }
      if (tubInserts.length > 0) {
        const { error: insErr } = await supabase.from('br_bulk_tubs').insert(tubInserts);
        if (insErr) throw insErr;
      }
      if (closingUpserts.length > 0) {
        const { error: clErr } = await supabase
          .from('br_flavour_counts')
          .upsert(closingUpserts, { onConflict: 'store_id,item_id,count_date,session' });
        if (clErr) throw clErr;
      }

      setAuditSaveMsg({
        text: `Saved ${tubInserts.length} weighed sealed bulk${tubInserts.length === 1 ? '' : 's'} into freezer tracking${closingUpserts.length > 0 ? ` + ${closingUpserts.length} closing count${closingUpserts.length === 1 ? '' : 's'} for ${auditDate}` : ''}.`,
        type: 'success',
      });
      await loadStoreBaseline();
    } catch (err) {
      setAuditSaveMsg({
        text: err instanceof Error ? err.message : 'Could not save freezer bulk weights.',
        type: 'error',
      });
    } finally {
      setSavingAuditBulks(false);
    }
  };

  // Compute live non-bulk rows adjusted for any mid-day uploaded Rista Sales By Items CSV
  const liveNonBulkAuditRows = useMemo(() => {
    const midDaySoldByItem: Record<string, number> = {};
    if (uploadedItems && brNonBulkBase.length > 0) {
      for (const sold of uploadedItems.items) {
        const matches = matchRistaLineToNonBulk(
          {
            entry_date: auditDate,
            item_name: sold.item_name,
            variant: sold.variant,
            category: sold.category,
            quantity_sold: sold.quantity_sold,
          },
          brNonBulkBase
        );
        for (const m of matches) {
          midDaySoldByItem[m.itemId] = (midDaySoldByItem[m.itemId] || 0) + m.deductQty;
        }
      }
    }
    return brNonBulkRows.map(r => {
      const midDay = midDaySoldByItem[r.id] || 0;
      const expected = Math.max(0, Math.round((r.live_qty - midDay) * 100) / 100);
      const rawAct = brNonBulkActual[r.id];
      const hasAct = rawAct !== undefined && rawAct.trim() !== '' && !isNaN(Number(rawAct));
      const actualNum = hasAct ? Number(rawAct) : null;
      const qtyForVal = actualNum !== null ? actualNum : expected;
      const stockVal = computeNonBulkValue(qtyForVal, r.pack_size, r.tjuk_price, r.include_in_value);
      return {
        ...r,
        midDaySold: midDay,
        expectedNow: expected,
        actualNum,
        variance: actualNum !== null ? Math.round((actualNum - expected) * 100) / 100 : null,
        stockVal,
      };
    });
  }, [brNonBulkRows, brNonBulkBase, uploadedItems, auditDate, brNonBulkActual]);

  const filteredNonBulkAudit = useMemo(() => {
    const q = brNonBulkSearch.trim().toLowerCase();
    return liveNonBulkAuditRows.filter(r => {
      if (brNonBulkCat !== 'All' && r.category_group !== brNonBulkCat) return false;
      if (!q) return true;
      return (
        r.item_name.toLowerCase().includes(q) ||
        r.flavour.toLowerCase().includes(q) ||
        r.sub_category.toLowerCase().includes(q) ||
        r.category_group.toLowerCase().includes(q)
      );
    });
  }, [liveNonBulkAuditRows, brNonBulkCat, brNonBulkSearch]);

  const totalNonBulkStockValue = useMemo(
    () => liveNonBulkAuditRows.reduce((s, r) => s + r.stockVal, 0),
    [liveNonBulkAuditRows]
  );

  const nonBulkEnteredCount = useMemo(
    () => Object.values(brNonBulkActual).filter(v => v.trim() !== '' && !isNaN(Number(v)) && Number(v) >= 0).length,
    [brNonBulkActual]
  );

  // Save audited physical counts for BR non-bulk items into br_nonbulk_stock
  const saveBRNonBulkAudit = async () => {
    if (!selectedStore || selectedStore.brand_id !== BR_BRAND_ID) return;
    const entries = Object.entries(brNonBulkActual)
      .filter(([, v]) => v.trim() !== '' && !isNaN(Number(v)) && Number(v) >= 0)
      .map(([id, v]) => ({ id, qty: Number(v) }));

    if (entries.length === 0) {
      setNonBulkSaveMsg({ text: 'Enter physical count for at least one non-bulk product before saving.', type: 'error' });
      return;
    }

    setSavingNonBulkAudit(true);
    setNonBulkSaveMsg(null);
    try {
      const nowIso = new Date().toISOString();
      await Promise.all(
        entries.map(async e => {
          const { error } = await supabase
            .from('br_nonbulk_stock')
            .update({
              quantity: e.qty,
              baseline_date: auditDate,
              updated_at: nowIso,
            })
            .eq('id', e.id);
          if (error) throw error;
        })
      );
      setNonBulkSaveMsg({
        text: `Saved ${entries.length} audited non-bulk count${entries.length === 1 ? '' : 's'} as ${auditDate} baseline. Live Store Inventory & Stock Value updated!`,
        type: 'success',
      });
      await loadStoreBaseline();
    } catch (err) {
      setNonBulkSaveMsg({
        text: err instanceof Error ? err.message : 'Could not save non-bulk audit counts.',
        type: 'error',
      });
    } finally {
      setSavingNonBulkAudit(false);
    }
  };

  // Cash calculations
  const activePosCash = uploadedSummary?.summary.cash_amount ?? cashBase.existingPosCash ?? null;
  const activeNetSales = uploadedSummary?.summary.net_sales ?? cashBase.existingNetSales ?? null;
  const expectedCash =
    cashBase.openingCash !== null && activePosCash !== null
      ? cashBase.openingCash + activePosCash - cashBase.expenses - cashBase.bankDeposits
      : null;

  const denomTotal = useMemo(() => {
    const notes = DENOMS.reduce((sum, d) => sum + d * (Number(denomCounts[d]) || 0), 0);
    return notes + (Number(coinsAmount) || 0);
  }, [denomCounts, coinsAmount]);

  const actualCash =
    manualActualCash !== '' ? Number(manualActualCash) : denomTotal > 0 ? denomTotal : null;
  const cashVariance =
    expectedCash !== null && actualCash !== null ? actualCash - expectedCash : null;

  const filteredStock = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    if (!q) return stockRows;
    return stockRows.filter(
      r =>
        r.name.toLowerCase().includes(q) ||
        (r.rangeName || '').toLowerCase().includes(q)
    );
  }, [stockRows, stockSearch]);

  const copyAuditReport = () => {
    const variances = stockRows
      .filter(r => r.actualQty !== '' && r.expectedQty !== null && Number(r.actualQty) !== r.expectedQty)
      .map(r => `- ${r.name}: Exp ${r.expectedQty}, Act ${r.actualQty} (Diff: ${Number(r.actualQty) - (r.expectedQty || 0)})`);

    const nbVariances = liveNonBulkAuditRows
      .filter(r => r.variance !== null && r.variance !== 0)
      .map(r => {
        const label = r.flavour && r.flavour.toLowerCase() !== r.item_name.toLowerCase() ? `${r.item_name} (${r.flavour})` : r.item_name;
        return `- ${label}: Exp ${r.expectedNow} ${r.unit}, Act ${r.actualNum} ${r.unit} (Diff: ${r.variance! > 0 ? '+' : ''}${r.variance})`;
      });

    const text = [
      `LIVE STORE AUDIT — ${selectedStore?.name || ''} (${auditDate})`,
      `Cash: Exp ${expectedCash !== null ? inr(expectedCash) : 'N/A'} | Act ${actualCash !== null ? inr(actualCash) : 'N/A'} | Var ${cashVariance !== null ? inr(cashVariance) : 'N/A'}`,
      `Compliance: DateTags=${checks.dateTagsOk ? 'OK' : 'ISSUE'}, Expiry=${checks.noExpiredItems ? 'OK' : 'ISSUE'}, Freezer=${checks.freezerTempOk ? 'OK' : 'ISSUE'}, FIFO=${checks.fifoFollowed ? 'OK' : 'ISSUE'}`,
      replacements.length > 0 ? `Replacements: ${replacements.map(r => `${r.returnedItem} -> ${r.givenQty}x ${r.givenItemName}`).join('; ')}` : '',
      variances.length > 0 ? `Stock Variances:\n${variances.join('\n')}` : 'Stock Variances: None logged',
      selectedStore?.brand_id === BR_BRAND_ID && liveNonBulkAuditRows.length > 0
        ? `Non-Bulk Stock Value (TJUK): ${inr(totalNonBulkStockValue)}${nbVariances.length > 0 ? `\nNon-Bulk Variances:\n${nbVariances.join('\n')}` : ''}`
        : '',
      auditRemarks ? `Remarks: ${auditRemarks}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    navigator.clipboard.writeText(text);
    setCopiedSummary(true);
    setTimeout(() => setCopiedSummary(false), 2500);
  };

  if (!authChecked) {
    return <div style={{ padding: '24px' }}>Checking permissions...</div>;
  }

  if (!isSuperAdmin) {
    return (
      <div style={{ padding: '40px', maxWidth: '600px', margin: '0 auto', textAlign: 'center' }}>
        <h2 style={{ fontSize: '20px', fontWeight: 700 }}>Super Admin Only</h2>
        <p style={{ color: '#6b7280' }}>This live audit tool is restricted to Super Admin accounts.</p>
      </div>
    );
  }

  const cardStyle: React.CSSProperties = {
    border: '1px solid var(--border-color)',
    borderRadius: '12px',
    padding: '20px',
    background: 'var(--bg-card)',
    color: 'var(--text-primary)',
    marginBottom: '20px',
  };

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-color)',
    borderRadius: '6px',
  };

  return (
    <div style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto', color: 'var(--text-primary)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '20px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>🔍 Live Store Audit</h1>
          <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0', fontSize: '14px' }}>
            Walk into any store anytime, upload till-now Rista files, and verify cash, sellable stock &amp; compliance.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            value={selectedStoreId}
            onChange={e => {
              setSelectedStoreId(e.target.value);
              setUploadedSummary(null);
              setUploadedItems(null);
              setUploadWarning(null);
              setReplacements([]);
            }}
            style={{ ...inputStyle, padding: '8px 12px', borderRadius: '8px', fontSize: '14px', minWidth: '220px' }}
          >
            {stores.map(s => (
              <option key={s.id} value={s.id} style={{ background: '#12121a', color: '#fff' }}>
                {s.name} ({s.brand_name})
              </option>
            ))}
          </select>

          <input
            type="date"
            value={auditDate}
            onChange={e => setAuditDate(e.target.value)}
            style={{ ...inputStyle, padding: '8px 12px', borderRadius: '8px', fontSize: '14px' }}
          />

          <button
            onClick={loadStoreBaseline}
            disabled={loading}
            style={{ padding: '8px 14px', borderRadius: '8px', background: 'rgba(255, 255, 255, 0.08)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', cursor: 'pointer', fontSize: '14px' }}
          >
            {loading ? 'Loading...' : 'Refresh'}
          </button>

          <button
            onClick={copyAuditReport}
            style={{ padding: '8px 14px', borderRadius: '8px', background: '#2563eb', color: '#fff', border: 'none', cursor: 'pointer', fontSize: '14px', fontWeight: 600 }}
          >
            {copiedSummary ? '✓ Copied!' : 'Copy Summary'}
          </button>
        </div>
      </div>

      {/* Mid-day Rista Upload Box */}
      <div style={{ border: '2px dashed rgba(255, 255, 255, 0.18)', borderRadius: '12px', padding: '16px', background: 'rgba(255, 255, 255, 0.03)', color: 'var(--text-primary)', marginBottom: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <strong style={{ color: 'var(--text-primary)' }}>Upload Till-Now Rista CSVs (Non-destructive)</strong>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '2px' }}>
              Drop <em>Sales Summary</em> and/or <em>Sales By Items</em> exported right now. Will not overwrite EOD data.
            </div>
          </div>
          <input
            type="file"
            multiple
            accept=".csv,.xlsx,.xls"
            onChange={e => handleFileUpload(e.target.files)}
            style={{ fontSize: '13px', color: 'var(--text-secondary)' }}
          />
        </div>

        {(uploadedSummary || uploadedItems || uploadWarning) && (
          <div style={{ marginTop: '12px', display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '13px' }}>
            {uploadedSummary && (
              <span style={{ background: 'rgba(16, 185, 129, 0.16)', color: '#6ee7b7', border: '1px solid rgba(16, 185, 129, 0.35)', padding: '4px 10px', borderRadius: '999px' }}>
                ✓ Summary: {uploadedSummary.fileName} (Net: {inr(uploadedSummary.summary.net_sales)}, Cash: {inr(uploadedSummary.summary.cash_amount)}, UPI: {inr(uploadedSummary.summary.upi_amount)}, Card: {inr(uploadedSummary.summary.card_amount)})
              </span>
            )}
            {uploadedItems && (
              <span style={{ background: 'rgba(59, 130, 246, 0.16)', color: '#93c5fd', border: '1px solid rgba(59, 130, 246, 0.35)', padding: '4px 10px', borderRadius: '999px' }}>
                ✓ Items: {uploadedItems.fileName} ({uploadedItems.items.length} rows)
              </span>
            )}
            {uploadWarning && (
              <span style={{ background: 'rgba(245, 158, 11, 0.16)', color: '#fcd34d', border: '1px solid rgba(245, 158, 11, 0.35)', padding: '4px 10px', borderRadius: '999px' }}>
                ⚠️ {uploadWarning}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Cash Audit Section */}
      <div style={cardStyle}>
        <h2 style={{ fontSize: '18px', fontWeight: 600, margin: '0 0 14px', color: 'var(--text-primary)' }}>💰 Live Cash Drawer Audit</h2>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '16px' }}>
          <div style={{ padding: '12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px' }}>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              Opening Cash ({cashBase.openingSource === 'today_morning' ? 'Today Morning' : cashBase.openingSource === 'prev_evening' ? `Carry-fwd ${displayDate(cashBase.openingDate || '')}` : 'Missing'})
            </div>
            <div style={{ fontSize: '18px', fontWeight: 700, marginTop: '4px', color: 'var(--text-primary)' }}>
              {cashBase.openingCash !== null ? inr(cashBase.openingCash) : '—'}
            </div>
          </div>

          <div style={{ padding: '12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px' }}>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              POS Cash Sales {uploadedSummary ? '(From Upload)' : '(Stored)'}
            </div>
            <div style={{ fontSize: '18px', fontWeight: 700, marginTop: '4px', color: 'var(--text-primary)' }}>
              {activePosCash !== null ? inr(activePosCash) : '—'}
            </div>
            {activeNetSales !== null && (
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Total Net Sales: {inr(activeNetSales)}</div>
            )}
          </div>

          <div style={{ padding: '12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px' }}>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Expenses &amp; Deposits</div>
            <div style={{ fontSize: '18px', fontWeight: 700, marginTop: '4px', color: 'var(--text-primary)' }}>
              -{inr(cashBase.expenses + cashBase.bankDeposits)}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
              Exp: {inr(cashBase.expenses)} · Dep: {inr(cashBase.bankDeposits)}
            </div>
          </div>

          <div style={{ padding: '12px', background: 'rgba(59, 130, 246, 0.14)', borderRadius: '8px', border: '1px solid rgba(59, 130, 246, 0.35)' }}>
            <div style={{ fontSize: '12px', color: '#93c5fd', fontWeight: 600 }}>Expected Cash in Drawer</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: '#dbeafe', marginTop: '4px' }}>
              {expectedCash !== null ? inr(expectedCash) : '—'}
            </div>
          </div>

          <div style={{
            padding: '12px',
            background: cashVariance === null ? 'rgba(255, 255, 255, 0.04)' : Math.abs(cashVariance) < 10 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
            border: `1px solid ${cashVariance === null ? 'rgba(255, 255, 255, 0.08)' : Math.abs(cashVariance) < 10 ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
            borderRadius: '8px',
          }}>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)', fontWeight: 600 }}>Cash Variance</div>
            <div style={{ fontSize: '20px', fontWeight: 800, marginTop: '4px', color: cashVariance === null ? 'var(--text-secondary)' : Math.abs(cashVariance) < 10 ? '#34d399' : '#f87171' }}>
              {cashVariance === null
                ? 'Enter actual'
                : cashVariance === 0
                  ? 'EXACT MATCH'
                  : cashVariance > 0
                    ? `+${inr(cashVariance)} EXTRA`
                    : `${inr(cashVariance)} SHORT`}
            </div>
          </div>
        </div>

        {/* Quick Denomination Counter */}
        <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px' }}>
          <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '8px', color: 'var(--text-secondary)' }}>Quick Drawer Count (Optional)</div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
            {DENOMS.map(d => (
              <label key={d} style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '13px', color: 'var(--text-primary)' }}>
                <span style={{ color: 'var(--text-secondary)' }}>₹{d}×</span>
                <input
                  type="number"
                  min="0"
                  placeholder="0"
                  value={denomCounts[d] || ''}
                  onChange={e => setDenomCounts(prev => ({ ...prev, [d]: e.target.value }))}
                  style={{ ...inputStyle, width: '56px', padding: '4px 6px' }}
                />
              </label>
            ))}
            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '13px', color: 'var(--text-primary)' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Coins ₹</span>
              <input
                type="number"
                min="0"
                placeholder="0"
                value={coinsAmount}
                onChange={e => setCoinsAmount(e.target.value)}
                style={{ ...inputStyle, width: '70px', padding: '4px 6px' }}
              />
            </label>
            <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>or Manual Total:</span>
            <input
              type="number"
              placeholder="Actual ₹"
              value={manualActualCash}
              onChange={e => setManualActualCash(e.target.value)}
              style={{ ...inputStyle, width: '110px', padding: '6px 8px', fontWeight: 600 }}
            />
          </div>
        </div>
      </div>

      {/* Stock Audit Section */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <h2 style={{ fontSize: '18px', fontWeight: 600, margin: 0, color: 'var(--text-primary)' }}>
              📦 Live Fridge &amp; Sellable Stock Audit{' '}
              {selectedStore?.brand_id === BR_BRAND_ID
                ? '(Baskin Robbins Bulk Audit)'
                : selectedStore?.brand_id === PANCAKES_BRAND_ID
                  ? '(99 Pancakes)'
                  : ''}
            </h2>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
              {selectedStore?.brand_id === BR_BRAND_ID
                ? `Weigh inside-freezer sealed bulks (machine weight with ${EMPTY_BOX_GRAMS}g box) and open display bulk. Auto-deducts ${EMPTY_BOX_GRAMS}g per box.`
                : selectedStore?.brand_id === PANCAKES_BRAND_ID
                  ? 'Tracks daily weighed stock (spreads, syrups, toppings, dairy & batters). Expected = Prev Close + Deliv + Prep − Waste − Sold − Replacements.'
                  : 'Shows sellable items only (disposables like cups, napkins, spoons excluded). Expected = Last Count + Deliv − Waste − Sold − Replacements.'}
            </div>
          </div>

          <input
            type="text"
            placeholder={selectedStore?.brand_id === BR_BRAND_ID ? 'Search flavour...' : 'Search sellable item...'}
            value={stockSearch}
            onChange={e => setStockSearch(e.target.value)}
            style={{ ...inputStyle, padding: '6px 12px', borderRadius: '8px', fontSize: '13px', minWidth: '200px' }}
          />
        </div>

        {selectedStore?.brand_id === BR_BRAND_ID && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '10px 12px', background: 'rgba(59, 130, 246, 0.12)', border: '1px solid rgba(59, 130, 246, 0.3)', borderRadius: '8px', marginBottom: '12px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#bfdbfe', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={alsoSaveClosing}
                onChange={e => setAlsoSaveClosing(e.target.checked)}
              />
              Also save weighed bulks + open scale weights as <strong>{auditDate} Closing Weigh</strong>
            </label>
            <button
              type="button"
              onClick={saveBRFreezerBulks}
              disabled={savingAuditBulks}
              style={{
                padding: '7px 14px', borderRadius: '8px', border: 'none',
                background: '#2563eb', color: '#fff', fontWeight: 600, fontSize: '13px', cursor: 'pointer',
              }}
            >
              {savingAuditBulks ? 'Saving…' : '💾 Save Weighed Freezer Bulks'}
            </button>
          </div>
        )}

        {auditSaveMsg && (
          <div style={{
            padding: '10px 12px', borderRadius: '8px', marginBottom: '12px', fontSize: '13px', fontWeight: 500,
            background: auditSaveMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
            color: auditSaveMsg.type === 'success' ? '#6ee7b7' : '#fca5a5',
            border: `1px solid ${auditSaveMsg.type === 'success' ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
          }}>
            {auditSaveMsg.text}
          </div>
        )}

        {unmappedSkus.length > 0 && (
          <div style={{ background: 'rgba(245, 158, 11, 0.14)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: '8px', padding: '10px 12px', marginBottom: '12px', fontSize: '13px', color: '#fcd34d' }}>
            <strong>⚠️ {unmappedSkus.length} Sold Item(s) in CSV not matched to stock items:</strong>{' '}
            {unmappedSkus.slice(0, 6).map(u => `${u.name} (${u.qty})`).join(', ')}
            {unmappedSkus.length > 6 ? ` +${unmappedSkus.length - 6} more` : ''}
          </div>
        )}

        <div style={{ overflowX: 'auto' }}>
          {selectedStore?.brand_id === BR_BRAND_ID ? (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                  <th style={{ padding: '8px' }}>Flavour</th>
                  <th style={{ padding: '8px' }}>Opening / Base</th>
                  <th style={{ padding: '8px' }}>+Deliv / −Waste / −Sold</th>
                  <th style={{ padding: '8px', background: 'rgba(59, 130, 246, 0.14)', color: '#93c5fd' }}>Expected Total &amp; Open Scale</th>
                  <th style={{ padding: '8px' }}>Inside Freezer Bulks (Scale g)</th>
                  <th style={{ padding: '8px' }}>Open Bulk (Scale g)</th>
                  <th style={{ padding: '8px' }}>Variance</th>
                </tr>
              </thead>
              <tbody>
                {filteredStock.map(r => {
                  const tare = r.tareGrams || EMPTY_BOX_GRAMS;
                  const sealedList = r.actualSealedWeights || [];
                  const actualSealedNet = r.isRollCake
                    ? 0
                    : sealedList.reduce((sum, raw) => {
                        const g = parseScaleGrossGrams(raw, true);
                        return sum + (g !== null && g > tare ? g - tare : 0);
                      }, 0);
                  const trackedSealedNet = r.isRollCake
                    ? 0
                    : computeSealedGrams((r.trackedSealedTubs || []).length, r.trackedSealedTubs, r.fullBoxGrams || FULL_BOX_GRAMS).sealedGrams;
                  const openGrossParsed = (r.actualOpenGross || '').trim() ? parseScaleGrossGrams(r.actualOpenGross || '', true) : null;
                  const actualOpenNet = openGrossParsed !== null && openGrossParsed > tare ? openGrossParsed - tare : 0;
                  const hasActual = !r.isRollCake && (sealedList.some(w => w.trim() !== '') || (r.actualOpenGross || '').trim() !== '');
                  const actualTotalNet = actualSealedNet + actualOpenNet;
                  const variance = r.expectedQty !== null && hasActual ? Math.round(actualTotalNet - r.expectedQty) : null;
                  const expectedOpenNet = r.expectedQty !== null ? Math.max(0, r.expectedQty - (actualSealedNet || trackedSealedNet)) : null;
                  const expectedOpenGross = expectedOpenNet !== null && expectedOpenNet > 0 ? expectedOpenNet + tare : null;

                  return (
                    <tr key={r.itemId} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.06)', verticalAlign: 'top' }}>
                      <td style={{ padding: '8px', fontWeight: 600, color: 'var(--text-primary)' }}>
                        <div>{r.name}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 400 }}>
                          {r.rangeName}
                          {r.activeOpenTub && (
                            <span style={{ marginLeft: '6px', color: '#60a5fa' }}>
                              · Open: {Math.round(r.activeOpenTub.gross_grams)}g{r.activeOpenTub.opened_mode === 'transfer' ? ' (Transfer)' : ''}
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: '8px', color: 'var(--text-primary)' }}>
                        {r.baselineQty !== null ? (
                          <>
                            <strong>{r.baselineQty} g</strong>
                            <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{r.baselineSession} ({r.baselineDate})</div>
                          </>
                        ) : '—'}
                      </td>
                      <td style={{ padding: '8px', fontSize: '12px' }}>
                        <span style={{ color: '#34d399' }}>+{r.deliveries}g</span>{' / '}
                        <span style={{ color: '#f87171' }}>−{r.wastage}g</span>{' / '}
                        <span style={{ color: '#60a5fa' }}>−{r.soldConsumption}g</span>
                      </td>
                      <td style={{ padding: '8px', background: 'rgba(59, 130, 246, 0.12)', color: '#dbeafe' }}>
                        <div style={{ fontWeight: 700 }}>{r.expectedQty !== null ? `${r.expectedQty} g net` : '—'}</div>
                        {expectedOpenGross !== null && (
                          <div style={{ fontSize: '11px', color: '#93c5fd', marginTop: '2px' }}>
                            Open on scale: <strong>~{Math.round(expectedOpenGross)} g</strong> (with {tare}g box)
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '8px' }}>
                        {r.isRollCake ? (
                          <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Roll cake (fixed)</span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>
                              {sealedList.map((w, idx) => (
                                <div key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    placeholder="2730"
                                    value={w}
                                    onChange={e => {
                                      const val = e.target.value.replace(/[^0-9.]/g, '');
                                      setStockRows(prev =>
                                        prev.map(item => {
                                          if (item.itemId !== r.itemId) return item;
                                          const next = [...(item.actualSealedWeights || [])];
                                          next[idx] = val;
                                          return { ...item, actualSealedWeights: next };
                                        })
                                      );
                                    }}
                                    style={{ ...inputStyle, width: '68px', padding: '3px 5px', borderRadius: '5px', fontSize: '12px' }}
                                  />
                                  <button
                                    type="button"
                                    title="Remove box"
                                    onClick={() => {
                                      setStockRows(prev =>
                                        prev.map(item => {
                                          if (item.itemId !== r.itemId) return item;
                                          const next = [...(item.actualSealedWeights || [])];
                                          next.splice(idx, 1);
                                          return { ...item, actualSealedWeights: next };
                                        })
                                      );
                                    }}
                                    style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: '12px', padding: '0 2px' }}
                                  >
                                    ×
                                  </button>
                                </div>
                              ))}
                              <button
                                type="button"
                                onClick={() => {
                                  setStockRows(prev =>
                                    prev.map(item =>
                                      item.itemId === r.itemId
                                        ? { ...item, actualSealedWeights: [...(item.actualSealedWeights || []), ''] }
                                        : item
                                    )
                                  );
                                }}
                                style={{ padding: '2px 7px', borderRadius: '5px', border: '1px solid rgba(59, 130, 246, 0.45)', background: 'rgba(59, 130, 246, 0.16)', color: '#93c5fd', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                              >
                                + Box
                              </button>
                            </div>
                            {actualSealedNet > 0 && (
                              <div style={{ fontSize: '11px', color: '#34d399' }}>
                                Sealed net: {Math.round(actualSealedNet)} g ({sealedList.filter(x => x.trim()).length} box{sealedList.filter(x => x.trim()).length === 1 ? '' : 'es'})
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '8px' }}>
                        <input
                          type="number"
                          inputMode="decimal"
                          placeholder="Scale g"
                          value={r.actualOpenGross || ''}
                          onChange={e => {
                            const val = e.target.value.replace(/[^0-9.]/g, '');
                            setStockRows(prev =>
                              prev.map(item =>
                                item.itemId === r.itemId ? { ...item, actualOpenGross: val } : item
                              )
                            );
                          }}
                          style={{ ...inputStyle, width: '78px', padding: '4px 6px', fontSize: '12px' }}
                        />
                        {actualOpenNet > 0 && (
                          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                            Net {Math.round(actualOpenNet)} g
                          </div>
                        )}
                      </td>
                      <td style={{
                        padding: '8px', fontWeight: 700,
                        color: variance === null ? 'var(--text-muted)' : Math.abs(variance) <= 30 ? '#34d399' : variance < 0 ? '#f87171' : '#fbbf24',
                      }}>
                        {variance === null ? '—' : variance === 0 ? 'OK' : variance > 0 ? `+${variance} g` : `${variance} g`}
                      </td>
                    </tr>
                  );
                })}
                {filteredStock.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ padding: '20px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                      No flavours found for this store.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={{ padding: '8px' }}>Item</th>
                <th style={{ padding: '8px' }}>{selectedStore?.brand_id === PANCAKES_BRAND_ID ? 'Opening (Prev Close)' : 'Last Count'}</th>
                <th style={{ padding: '8px' }}>+ Deliv</th>
                {selectedStore?.brand_id === PANCAKES_BRAND_ID && <th style={{ padding: '8px' }}>Prep (+/−)</th>}
                <th style={{ padding: '8px' }}>− Waste</th>
                <th style={{ padding: '8px' }}>− Sold</th>
                <th style={{ padding: '8px' }}>− Repl</th>
                <th style={{ padding: '8px', background: 'rgba(59, 130, 246, 0.14)', color: '#93c5fd' }}>Expected Now</th>
                <th style={{ padding: '8px' }}>Actual Count</th>
                <th style={{ padding: '8px' }}>Variance</th>
              </tr>
            </thead>
            <tbody>
              {filteredStock.map(r => {
                const actualNum = r.actualQty !== '' ? Number(r.actualQty) : null;
                const variance =
                  r.expectedQty !== null && actualNum !== null
                    ? Math.round((actualNum - r.expectedQty) * 10) / 10
                    : null;

                return (
                  <tr key={r.itemId} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.06)' }}>
                    <td style={{ padding: '8px', fontWeight: 500, color: 'var(--text-primary)' }}>
                      <div>
                        {r.name} <span style={{ color: 'var(--text-secondary)', fontSize: '11px' }}>({r.unit})</span>
                      </div>
                      {r.rangeName && (
                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 400 }}>{r.rangeName}</div>
                      )}
                    </td>
                    <td style={{ padding: '8px', color: 'var(--text-primary)' }}>
                      {r.baselineQty !== null ? (
                        <>
                          <strong>{r.baselineQty}</strong> <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>({r.baselineDate})</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td style={{ padding: '8px', color: '#34d399' }}>{r.deliveries > 0 ? `+${r.deliveries}` : '0'}</td>
                    {selectedStore?.brand_id === PANCAKES_BRAND_ID && (
                      <td style={{ padding: '8px', fontSize: '12px', whiteSpace: 'nowrap' }}>
                        {(r.prepIn || 0) > 0 && <div style={{ color: '#34d399' }}>+{r.prepIn}</div>}
                        {(r.prepOut || 0) > 0 && <div style={{ color: '#fbbf24' }}>−{r.prepOut}</div>}
                        {!(r.prepIn || 0) && !(r.prepOut || 0) && <span style={{ color: 'var(--text-muted)' }}>—</span>}
                      </td>
                    )}
                    <td style={{ padding: '8px', color: '#f87171' }}>{r.wastage > 0 ? `-${r.wastage}` : '0'}</td>
                    <td style={{ padding: '8px', color: '#60a5fa' }}>{r.soldConsumption > 0 ? `-${r.soldConsumption}` : '0'}</td>
                    <td style={{ padding: '8px', color: '#a78bfa' }}>{r.replacementAdj > 0 ? `-${r.replacementAdj}` : '0'}</td>
                    <td style={{ padding: '8px', fontWeight: 700, background: 'rgba(59, 130, 246, 0.12)', color: '#dbeafe' }}>
                      {r.expectedQty !== null ? `${r.expectedQty} ${r.unit}` : '—'}
                    </td>
                    <td style={{ padding: '8px' }}>
                      <input
                        type="number"
                        placeholder="Count"
                        value={r.actualQty}
                        onChange={e => {
                          const val = e.target.value;
                          setStockRows(prev =>
                            prev.map(item =>
                              item.itemId === r.itemId ? { ...item, actualQty: val } : item
                            )
                          );
                        }}
                        style={{ ...inputStyle, width: '80px', padding: '4px 6px' }}
                      />
                    </td>
                    <td style={{ padding: '8px', fontWeight: 700, color: variance === null ? 'var(--text-muted)' : variance === 0 ? '#34d399' : '#f87171' }}>
                      {variance === null ? '—' : variance === 0 ? 'OK' : variance > 0 ? `+${variance}` : variance}
                    </td>
                  </tr>
                );
              })}
              {filteredStock.length === 0 && (
                <tr>
                  <td colSpan={selectedStore?.brand_id === PANCAKES_BRAND_ID ? 10 : 9} style={{ padding: '20px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                    No sellable stock items found for this store.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          )}
        </div>
      </div>

      {/* BR Non-Bulk Products Audit Section (Prepack, Cakes, Sticks & Bars, Bakery & Waffles, Syrups & Spreads) */}
      {selectedStore?.brand_id === BR_BRAND_ID && liveNonBulkAuditRows.length > 0 && (
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
            <div>
              <h2 style={{ fontSize: '18px', fontWeight: 600, margin: 0, color: 'var(--text-primary)' }}>
                🍡 Non-Bulk Products Audit (Prepack, Cakes, Sticks &amp; Bars, Bakery &amp; Syrups)
              </h2>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                Expected = Last Audited Baseline + Stock Inward − Outward − POS Sales{uploadedItems ? ' − Uploaded Mid-Day Sales' : ''}. Saving updates Live Store Inventory &amp; Stock Value.
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div style={{ padding: '6px 12px', borderRadius: '8px', background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.35)', fontSize: '13px', fontWeight: 700, color: '#6ee7b7' }}>
                Non-Bulk Value: {inr(totalNonBulkStockValue)}
              </div>
              <button
                type="button"
                onClick={saveBRNonBulkAudit}
                disabled={savingNonBulkAudit || nonBulkEnteredCount === 0}
                style={{
                  padding: '7px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: nonBulkEnteredCount > 0 ? '#059669' : 'rgba(255, 255, 255, 0.12)',
                  color: nonBulkEnteredCount > 0 ? '#fff' : 'var(--text-secondary)',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: nonBulkEnteredCount > 0 ? 'pointer' : 'not-allowed',
                }}
              >
                {savingNonBulkAudit ? 'Saving…' : `💾 Save Audited Counts (${nonBulkEnteredCount})`}
              </button>
            </div>
          </div>

          {nonBulkSaveMsg && (
            <div style={{
              padding: '10px 12px',
              borderRadius: '8px',
              marginBottom: '12px',
              fontSize: '13px',
              fontWeight: 500,
              background: nonBulkSaveMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
              color: nonBulkSaveMsg.type === 'success' ? '#6ee7b7' : '#fca5a5',
              border: `1px solid ${nonBulkSaveMsg.type === 'success' ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
            }}>
              {nonBulkSaveMsg.text}
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
            {(['All', 'Prepack', 'Cakes', 'Sticks & Bars', 'Bakery & Waffles', 'Syrups & Spreads'] as const).map(cat => {
              const active = brNonBulkCat === cat;
              const meta = STOCK_CATEGORY_META[cat];
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setBrNonBulkCat(cat)}
                  style={{
                    padding: '4px 11px',
                    borderRadius: '999px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: active ? '1px solid #3b82f6' : '1px solid var(--border-color)',
                    background: active ? '#2563eb' : 'rgba(255, 255, 255, 0.05)',
                    color: active ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  {meta ? `${meta.icon} ` : ''}{cat}
                </button>
              );
            })}
            <input
              type="text"
              placeholder="Search stick, cake, 700ml, brownie..."
              value={brNonBulkSearch}
              onChange={e => setBrNonBulkSearch(e.target.value)}
              style={{ ...inputStyle, marginLeft: 'auto', padding: '5px 10px', borderRadius: '8px', fontSize: '13px', minWidth: '200px' }}
            />
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                  <th style={{ padding: '8px' }}>Product</th>
                  <th style={{ padding: '8px' }}>Baseline</th>
                  <th style={{ padding: '8px' }}>+Inward / −Out / −Sold</th>
                  <th style={{ padding: '8px', background: 'rgba(59, 130, 246, 0.14)', color: '#93c5fd' }}>Expected Now</th>
                  <th style={{ padding: '8px' }}>Actual Count</th>
                  <th style={{ padding: '8px' }}>Variance</th>
                  <th style={{ padding: '8px', textAlign: 'right' }}>Stock Value</th>
                </tr>
              </thead>
              <tbody>
                {filteredNonBulkAudit.map(r => {
                  const displayName =
                    r.flavour && r.flavour.toLowerCase() !== r.item_name.toLowerCase()
                      ? `${r.item_name} — ${r.flavour}`
                      : r.item_name;
                  const totalSold = Math.round((r.sold_qty + r.midDaySold) * 100) / 100;
                  return (
                    <tr key={r.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.06)' }}>
                      <td style={{ padding: '8px', fontWeight: 600, color: 'var(--text-primary)' }}>
                        <div>{displayName}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 400 }}>
                          {STOCK_CATEGORY_META[r.category_group]?.icon || '📦'} {r.sub_category} · {r.unit}
                        </div>
                      </td>
                      <td style={{ padding: '8px', color: 'var(--text-primary)' }}>
                        <strong>{r.quantity} {r.unit}</strong>
                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{r.baseline_date}</div>
                      </td>
                      <td style={{ padding: '8px', fontSize: '12px' }}>
                        <span style={{ color: '#34d399' }}>+{r.inward_qty}</span>{' / '}
                        <span style={{ color: '#f87171' }}>−{r.outward_qty}</span>{' / '}
                        <span style={{ color: '#60a5fa' }}>−{totalSold}</span>
                      </td>
                      <td style={{ padding: '8px', fontWeight: 700, background: 'rgba(59, 130, 246, 0.12)', color: '#dbeafe' }}>
                        {r.expectedNow} {r.unit}
                      </td>
                      <td style={{ padding: '8px' }}>
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          placeholder={`${r.expectedNow}`}
                          value={brNonBulkActual[r.id] ?? ''}
                          onChange={e => setBrNonBulkActual(prev => ({ ...prev, [r.id]: e.target.value }))}
                          style={{ ...inputStyle, width: '84px', padding: '4px 6px', fontSize: '12px' }}
                        />
                      </td>
                      <td style={{
                        padding: '8px',
                        fontWeight: 700,
                        color: r.variance === null ? 'var(--text-muted)' : r.variance === 0 ? '#34d399' : r.variance < 0 ? '#f87171' : '#fbbf24',
                      }}>
                        {r.variance === null ? '—' : r.variance === 0 ? 'OK' : r.variance > 0 ? `+${r.variance} ${r.unit}` : `${r.variance} ${r.unit}`}
                      </td>
                      <td style={{ padding: '8px', textAlign: 'right', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {r.stockVal > 0 ? inr(r.stockVal) : '—'}
                      </td>
                    </tr>
                  );
                })}
                {filteredNonBulkAudit.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ padding: '18px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                      No matching non-bulk items.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Company Auditor Compliance Checklist */}
      <div style={{ ...cardStyle, marginBottom: 0 }}>
        <h2 style={{ fontSize: '18px', fontWeight: 600, margin: '0 0 12px', color: 'var(--text-primary)' }}>✅ Company Auditor Compliance Checklist</h2>
        <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', marginBottom: '12px', fontSize: '14px', color: 'var(--text-primary)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={checks.dateTagsOk}
              onChange={e => setChecks(p => ({ ...p, dateTagsOk: e.target.checked }))}
            />
            All Date Tags Present
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={checks.noExpiredItems}
              onChange={e => setChecks(p => ({ ...p, noExpiredItems: e.target.checked }))}
            />
            No Expired / Near-Expiry Products
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={checks.freezerTempOk}
              onChange={e => setChecks(p => ({ ...p, freezerTempOk: e.target.checked }))}
            />
            Freezer Temp OK
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={checks.fifoFollowed}
              onChange={e => setChecks(p => ({ ...p, fifoFollowed: e.target.checked }))}
            />
            FIFO Followed
          </label>
        </div>
        <textarea
          rows={2}
          placeholder="Auditor remarks (missing date tags, expired items found, freezer issues, etc.)..."
          value={auditRemarks}
          onChange={e => setAuditRemarks(e.target.value)}
          style={{ ...inputStyle, width: '100%', padding: '8px 10px', borderRadius: '8px', fontSize: '13px', boxSizing: 'border-box' }}
        />
      </div>
    </div>
  );
}
