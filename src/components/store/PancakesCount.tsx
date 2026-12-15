'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import styles from '@/app/(dashboard)/store/store.module.css';
import { useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, addDays, displayDate, isLateNightShift, formatDateTime, shortDate } from '@/lib/dates';
import { StockTabs } from '@/components/store/StockTabs';
import { PancakePrepRecipe, formatNetGrams, formatQty } from '@/lib/pancakes';
import { fetchStoreStaff } from '@/lib/staff';

type TrackedItem = {
  id: string;
  name: string;
  uom: string;
  full_box_grams: number | null;
  item_categories: { name: string; sort_order: number };
};

type PackEntry = { unopened: string; openNet: string };
const EMPTY_PACK: PackEntry = { unopened: '', openNet: '' };
type StaffMember = { id: string; name: string };

const isPackItem = (i: TrackedItem) => Number(i.full_box_grams) > 0;
const unitLabel = (uom: string) => (uom === 'ml' ? 'ml' : uom === 'pieces' ? 'pcs' : 'g');

/**
 * 99 Pancakes Closing Stock Weigh (Closing-only):
 * - Previous day's closing stock automatically carries forward as today's opening stock.
 * - Grouped by category (Spreads & Chocolates, Syrups & Compotes, Toppings & Garnishes, Base & Dairy, Prepared Batters).
 * - Pack + Open entry for pack items (e.g. Milk Tetra); Net weight (g) for all other items.
 * - Includes Batter Prepared Today (exact grams, proportional scaling) & Nutella Pastry / Cake Made Today.
 */
export function PancakesCount() {
  const { supabase, store, loading: storeLoading } = useActiveStore();
  const [items, setItems] = useState<TrackedItem[]>([]);
  const [recipes, setRecipes] = useState<PancakePrepRecipe[]>([]);

  const [values, setValues] = useState<Record<string, string>>({});
  const [packs, setPacks] = useState<Record<string, PackEntry>>({});
  const [savedToday, setSavedToday] = useState<Set<string>>(new Set());
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  // Previous closing count (= today's opening stock)
  const [prevClose, setPrevClose] = useState<Record<string, { qty: number; date: string }>>({});

  // Prep logs: nutella_* = piece count; *_batter = exact batter grams prepared today
  const [prepInputs, setPrepInputs] = useState<Record<string, string>>({});
  const [savedPrep, setSavedPrep] = useState<Set<string>>(new Set());

  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [staff, setStaff] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const [today, setToday] = useState(() => istDate());
  const isLateNight = isLateNightShift();
  const prevStoreIdRef = useRef<string | null>(null);
  const staffRef = useRef(staff);
  staffRef.current = staff;

  const showToast = (message: string, type: 'success' | 'error') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(async () => {
    if (!store) return;
    setLoading(true);
    let activeDate = today;
    if (prevStoreIdRef.current !== store.id) {
      prevStoreIdRef.current = store.id;
      activeDate = istDate();
      setToday(activeDate);
      setStaff('');
      staffRef.current = '';
      setValues({});
      setPacks({});
      setSavedToday(new Set());
      setLastSavedTime(null);
      setPrepInputs({});
      setSavedPrep(new Set());
    }

    const [st, { data: itemRows }, { data: counts }, { data: recipeRows }, { data: prepRows }] = await Promise.all([
      fetchStoreStaff(supabase, store.id),
      supabase.from('items')
        .select('id, name, uom, full_box_grams, item_categories!inner(brand_id, name, sort_order)')
        .eq('is_active', true)
        .eq('count_frequency', 'daily')
        .eq('item_categories.brand_id', store.brand_id)
        .order('name'),
      supabase.from('pancake_stock_counts')
        .select('item_id, count_date, session, unopened_boxes, open_net, quantity, staff_member_id, created_at, updated_at')
        .eq('store_id', store.id)
        .eq('session', 'closing')
        .gte('count_date', addDays(activeDate, -30))
        .lte('count_date', activeDate)
        .order('count_date', { ascending: false }),
      supabase.from('pancake_prep_recipes')
        .select('id, brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients')
        .eq('brand_id', store.brand_id)
        .order('code'),
      supabase.from('daily_prep_logs')
        .select('recipe_code, quantity, staff_member_id')
        .eq('store_id', store.id)
        .eq('entry_date', activeDate),
    ]);

    const list = ((itemRows || []) as unknown as TrackedItem[])
      .map(i => ({ ...i, full_box_grams: i.full_box_grams === null ? null : Number(i.full_box_grams) }))
      .sort((a, b) => (a.item_categories?.sort_order ?? 99) - (b.item_categories?.sort_order ?? 99) || a.name.localeCompare(b.name));

    const recipeList: PancakePrepRecipe[] = ((recipeRows || []) as unknown as PancakePrepRecipe[]).map(r => ({
      ...r,
      output_grams_per_unit: Number(r.output_grams_per_unit) || 0,
      ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
    }));

    const vals: Record<string, string> = {};
    const pks: Record<string, PackEntry> = {};
    const svd = new Set<string>();
    const prev: Record<string, { qty: number; date: string }> = {};
    let latestTs: string | null = null;
    let savedStaff = '';

    (counts || []).forEach(c => {
      if (c.count_date === activeDate) {
        const it = list.find(x => x.id === c.item_id);
        if (it && isPackItem(it)) {
          pks[c.item_id] = {
            unopened: String(c.unopened_boxes ?? 0),
            openNet: Number(c.open_net) > 0 ? String(c.open_net) : '',
          };
        } else {
          vals[c.item_id] = String(Number(c.quantity));
        }
        svd.add(c.item_id);
        const ts = c.updated_at || c.created_at;
        if (ts && (!latestTs || ts > latestTs)) latestTs = ts;
        if (c.staff_member_id && !savedStaff) savedStaff = c.staff_member_id;
      } else if (!prev[c.item_id]) {
        // Ordered DESC by count_date, so first row < activeDate is the most recent previous closing
        prev[c.item_id] = { qty: Number(c.quantity), date: c.count_date };
      }
    });

    const pInputs: Record<string, string> = {};
    const pDone = new Set<string>();
    (prepRows || []).forEach(p => {
      const rec = recipeList.find(r => r.code === p.recipe_code);
      if (rec && (rec.output_item_id || rec.code.endsWith('_batter')) && rec.output_grams_per_unit > 0) {
        pInputs[p.recipe_code] = String(Math.round(Number(p.quantity) * rec.output_grams_per_unit));
      } else {
        pInputs[p.recipe_code] = String(Number(p.quantity));
      }
      pDone.add(p.recipe_code);
      if (p.staff_member_id && !savedStaff) savedStaff = p.staff_member_id;
    });

    setStaffList(st || []);
    if (savedStaff && !staffRef.current) setStaff(savedStaff);
    else if ((st || []).length === 1 && !staffRef.current) setStaff((st || [])[0].id);

    setItems(list);
    setRecipes(recipeList);
    setValues(vals);
    setPacks(pks);
    setSavedToday(svd);
    setLastSavedTime(latestTs);
    setPrevClose(prev);
    setPrepInputs(pInputs);
    setSavedPrep(pDone);
    setLoading(false);
  }, [supabase, store, today]);

  useEffect(() => { load(); }, [load]);

  const computePackTotal = (item: TrackedItem, p: PackEntry): number =>
    (Number(p.unopened) || 0) * (Number(item.full_box_grams) || 1000) + (Number(p.openNet) || 0);
  const isPackEmpty = (p: PackEntry) => p.unopened.trim() === '' && p.openNet.trim() === '';

  const autoSaveItem = async (item: TrackedItem, valOverride?: string, packOverride?: PackEntry) => {
    if (!store) return;
    const packMode = isPackItem(item);
    const pk = packOverride || packs[item.id] || EMPTY_PACK;
    const raw = (valOverride !== undefined ? valOverride : values[item.id] ?? '').trim();
    const isEmpty = packMode ? isPackEmpty(pk) : raw === '';

    if (isEmpty) {
      if (savedToday.has(item.id)) {
        setSavingId(item.id);
        const { error } = await supabase
          .from('pancake_stock_counts')
          .delete()
          .eq('store_id', store.id)
          .eq('item_id', item.id)
          .eq('count_date', today)
          .eq('session', 'closing');
        setSavingId(null);
        if (error) showToast(`Could not clear ${item.name}: ${error.message}`, 'error');
        else setSavedToday(prev => { const n = new Set(prev); n.delete(item.id); return n; });
      }
      return;
    }

    if (!staffRef.current) {
      showToast('Select who is weighing at the top to enable auto-save', 'error');
      return;
    }

    let qty = 0;
    let unopenedBoxes = 0;
    let openNet = 0;
    if (packMode) {
      unopenedBoxes = Number(pk.unopened) || 0;
      openNet = Number(pk.openNet) || 0;
      if (isNaN(unopenedBoxes) || unopenedBoxes < 0 || isNaN(openNet) || openNet < 0) {
        showToast(`Check the numbers for ${item.name}`, 'error');
        return;
      }
      qty = computePackTotal(item, pk);
    } else {
      qty = Number(raw);
      if (isNaN(qty) || qty < 0) {
        showToast(`Check the net weight for ${item.name}`, 'error');
        return;
      }
    }

    setSavingId(item.id);
    const { data: { user } } = await supabase.auth.getUser();
    const nowIso = new Date().toISOString();

    const { error } = await supabase.from('pancake_stock_counts').upsert({
      store_id: store.id,
      item_id: item.id,
      count_date: today,
      session: 'closing',
      unopened_boxes: packMode ? unopenedBoxes : 0,
      open_net: packMode ? openNet : 0,
      quantity: qty,
      staff_member_id: staffRef.current,
      submitted_by_profile_id: user?.id,
      updated_at: nowIso,
    }, { onConflict: 'store_id,item_id,count_date,session' });

    setSavingId(null);
    if (error) {
      showToast(
        /row-level security/i.test(error.message)
          ? 'This day is closed for changes. Ask your manager.'
          : `Could not save ${item.name}: ${error.message}`,
        'error'
      );
    } else {
      setSavedToday(prev => new Set([...prev, item.id]));
      setLastSavedTime(nowIso);
    }
  };

  const autoSavePrep = async (recipe: PancakePrepRecipe, valOverride?: string) => {
    if (!store) return;
    const raw = (valOverride !== undefined ? valOverride : prepInputs[recipe.code] ?? '').trim();

    if (!raw || Number(raw) === 0) {
      if (savedPrep.has(recipe.code)) {
        const { error } = await supabase
          .from('daily_prep_logs')
          .delete()
          .eq('store_id', store.id)
          .eq('recipe_code', recipe.code)
          .eq('entry_date', today);
        if (error) showToast(`Could not clear prep log: ${error.message}`, 'error');
        else setSavedPrep(prev => { const n = new Set(prev); n.delete(recipe.code); return n; });
      }
      return;
    }

    if (!staffRef.current) {
      showToast('Select who is weighing at the top to enable auto-save', 'error');
      return;
    }

    const inputNum = Number(raw);
    if (isNaN(inputNum) || inputNum < 0) {
      showToast('Enter a valid non-negative number', 'error');
      return;
    }

    const isBatter = Boolean(recipe.output_item_id || recipe.code.endsWith('_batter'));
    if (isBatter && recipe.output_grams_per_unit <= 0) {
      showToast(`Set ${recipe.name} recipe grams in Setup → Recipes & Grammage first`, 'error');
      return;
    }

    const storedQty =
      isBatter && recipe.output_grams_per_unit > 0
        ? Number((inputNum / recipe.output_grams_per_unit).toFixed(4))
        : inputNum;

    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from('daily_prep_logs').upsert({
      store_id: store.id,
      recipe_code: recipe.code,
      entry_date: today,
      quantity: storedQty,
      staff_member_id: staffRef.current,
      submitted_by_profile_id: user?.id,
    }, { onConflict: 'store_id,recipe_code,entry_date' });

    if (error) showToast(`Could not save prep log: ${error.message}`, 'error');
    else setSavedPrep(prev => new Set([...prev, recipe.code]));
  };

  const fillEmptyWithZero = async () => {
    if (!store) return;
    if (!staffRef.current) { showToast('Select who is weighing at the top first', 'error'); return; }
    const emptyItems = items.filter(i => !savedToday.has(i.id));
    if (!emptyItems.length) return;
    if (!confirm(`Set ${emptyItems.length} unstocked item(s) to 0 for closing?`)) return;

    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    const nowIso = new Date().toISOString();
    const { error } = await supabase.from('pancake_stock_counts').upsert(
      emptyItems.map(i => ({
        store_id: store.id,
        item_id: i.id,
        count_date: today,
        session: 'closing',
        unopened_boxes: 0,
        open_net: 0,
        quantity: 0,
        staff_member_id: staffRef.current,
        submitted_by_profile_id: user?.id,
        updated_at: nowIso,
      })),
      { onConflict: 'store_id,item_id,count_date,session' }
    );
    setSaving(false);
    if (error) showToast('Could not save: ' + error.message, 'error');
    else { showToast(`Set ${emptyItems.length} item(s) to 0`, 'success'); load(); }
  };

  if (storeLoading || (loading && store)) return <div className={styles.spinner}></div>;
  if (!store) return <div className={styles.container}>No store is assigned to this login.</div>;

  const nutellaRecipes = recipes.filter(r => r.code.startsWith('nutella_'));
  const batterRecipes = recipes.filter(r => r.code === 'waffle_batter' || r.code === 'pancake_batter' || r.code === 'dark_batter');

  const shown = items.filter(i => !search.trim() || i.name.toLowerCase().includes(search.trim().toLowerCase()));
  const categories = Array.from(new Set(shown.map(i => i.item_categories?.name || 'Other')));
  const missingCount = items.filter(i => !savedToday.has(i.id)).length;

  return (
    <div className={styles.container}>
      <header className={styles.header} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 className={styles.title}>🌙 Closing Stock Weigh</h1>
          <p className={styles.subtitle}>
            Weigh <strong>every tracked item</strong> at closing · Active Sales Day: <strong>{displayDate(today)}</strong> ({savedToday.size}/{items.length} saved)
            {isLateNight && (
              <span style={{ display: 'block', color: 'var(--warning)', marginTop: '0.25rem', fontWeight: 500 }}>
                🌙 Post-midnight closing shift: Recording closing stock for {displayDate(today)} ({today})
              </span>
            )}
          </p>
        </div>
        <Link href="/store" className={styles.backLink}>← Back</Link>
      </header>

      <StockTabs />

      {lastSavedTime && (
        <div style={{ padding: '0.6rem 0.9rem', background: 'rgba(0,200,83,0.06)', border: '1px solid rgba(0,200,83,0.2)', borderRadius: '8px', marginBottom: '0.75rem', fontSize: '0.825rem', color: '#81c784', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          🕒 <strong>Closing weigh recorded at {formatDateTime(lastSavedTime)}</strong>
        </div>
      )}

      <div style={{ padding: '0.75rem 1rem', background: 'rgba(0,200,83,0.08)', border: '1px solid rgba(0,200,83,0.25)', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.88rem' }}>
        ⚡ <strong>Auto-save active:</strong> Closing stock automatically carries forward as tomorrow&apos;s opening stock.
      </div>

      <p className={styles.statusText} style={{ marginBottom: '1rem' }}>
        Enter <strong>net weight in grams</strong> (subtract container weight before entering). For pack items like <strong>Milk Tetra</strong>, enter <strong>unopened packs</strong> + <strong>open pack (ml)</strong>. Log overcooked/spilled waffle or pancake batter in the <strong>🗑️ Wasted</strong> tab.
      </p>

      <div className={styles.controls} style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        <select
          className={styles.select}
          value={staff}
          onChange={e => setStaff(e.target.value)}
          style={{ border: !staff ? '2px solid var(--warning)' : undefined }}
        >
          <option value="">⚠️ Select who is weighing (required for auto-save)</option>
          {staffList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input className={styles.input} style={{ flex: 1, minWidth: 180 }} placeholder="Search item…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {missingCount > 0 && (
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', margin: '0.75rem 0 1rem' }}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={fillEmptyWithZero}
            disabled={saving}
            style={{ fontSize: '0.82rem', padding: '0.45rem 0.8rem', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '6px' }}
          >
            ⚡ Set {missingCount} unstocked item{missingCount > 1 ? 's' : ''} to 0
          </button>
        </div>
      )}

      {/* Batter Prepared Today */}
      {batterRecipes.length > 0 && !search.trim() && (
        <div className={styles.categorySection} style={{ marginBottom: '1.25rem' }}>
          <h2 className={styles.categoryHeader}>🥣 Batter Prepared Today (Exact Grams)</h2>
          <p className={styles.statusText} style={{ marginBottom: '0.75rem' }}>
            Enter total grams of Waffle &amp; Pancake batter prepared today. <strong>Miracle Premix, Oil &amp; Butter</strong> scale proportionally and deduct automatically.
          </p>
          <div className={styles.itemGrid}>
            {batterRecipes.map(r => {
              const batterGrams = Number(prepInputs[r.code] || 0);
              const unset = r.output_grams_per_unit <= 0;
              const ratio = !unset ? batterGrams / r.output_grams_per_unit : 0;
              return (
                <div key={r.code} className={styles.itemRow}>
                  <div className={styles.itemInfo}>
                    <span className={styles.itemName}>
                      {r.name}
                      {savedPrep.has(r.code) && <span style={{ color: 'var(--success)', fontSize: '0.8rem', marginLeft: '0.5rem' }}>✓ saved</span>}
                    </span>
                    <span className={styles.badge}>g made</span>
                  </div>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    className={styles.input}
                    value={prepInputs[r.code] ?? ''}
                    placeholder={unset ? 'Set batter recipe in Setup first' : 'Total batter made today (grams)'}
                    onChange={e => setPrepInputs(p => ({ ...p, [r.code]: e.target.value }))}
                    onWheel={e => e.currentTarget.blur()}
                    onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                    onBlur={e => autoSavePrep(r, e.currentTarget.value)}
                  />
                  {unset && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--warning)' }}>
                      ⏳ Recipe grams not set yet — enter them in Items &amp; Products → Recipes &amp; Grammage
                    </div>
                  )}
                  {batterGrams > 0 && ratio > 0 && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                      +{formatNetGrams(batterGrams)} batter · uses{' '}
                      {r.ingredients.map(ing => `${ing.item_name} ${formatNetGrams(ratio * ing.grams_per_unit)}`).join(', ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <p className={styles.statusText}>No daily tracked items set up yet — ask your manager.</p>
      ) : (
        <div className={styles.formContainer}>
          {categories.map(cat => (
            <div key={cat} className={styles.categorySection}>
              <h2 className={styles.categoryHeader}>{cat}</h2>
              <div className={styles.itemGrid}>
                {shown.filter(i => (i.item_categories?.name || 'Other') === cat).map(i => {
                  const isNutella = i.name.toLowerCase().includes('nutella');
                  const packMode = isPackItem(i);
                  const pk = packs[i.id] || EMPTY_PACK;
                  const val = values[i.id] ?? '';
                  const isItemSaved = savedToday.has(i.id);
                  const isItemSaving = savingId === i.id;
                  const prev = prevClose[i.id];

                  return (
                    <div key={i.id} className={styles.itemRow}>
                      <div className={styles.itemInfo}>
                        <span className={styles.itemName}>
                          {i.name}
                          {isItemSaving ? (
                            <span style={{ color: 'var(--warning)', fontSize: '0.78rem', marginLeft: '0.5rem' }}>saving…</span>
                          ) : isItemSaved ? (
                            <span style={{ color: 'var(--success)', fontSize: '0.78rem', marginLeft: '0.5rem' }}>✓ saved</span>
                          ) : null}
                        </span>
                        <span className={styles.badge}>
                          {packMode ? `packs + ${unitLabel(i.uom)}` : `net ${unitLabel(i.uom)}`}
                        </span>
                      </div>

                      {packMode ? (
                        <>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <input
                              type="number"
                              inputMode="numeric"
                              min="0"
                              step="1"
                              className={styles.input}
                              style={{ maxWidth: 135 }}
                              value={pk.unopened}
                              placeholder="Unopened packs"
                              onChange={e => {
                                const updated = { ...pk, unopened: e.target.value.replace(/[^0-9]/g, '') };
                                setPacks(x => ({ ...x, [i.id]: updated }));
                              }}
                              onWheel={e => e.currentTarget.blur()}
                              onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                              onBlur={() => autoSaveItem(i, undefined, pk)}
                            />
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              className={styles.input}
                              value={pk.openNet}
                              placeholder={`Open pack (${unitLabel(i.uom)})`}
                              onChange={e => {
                                const updated = { ...pk, openNet: e.target.value.replace(/[^0-9.]/g, '') };
                                setPacks(x => ({ ...x, [i.id]: updated }));
                              }}
                              onWheel={e => e.currentTarget.blur()}
                              onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                              onBlur={() => autoSaveItem(i, undefined, pk)}
                            />
                          </div>
                          {!isPackEmpty(pk) && (
                            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                              = {formatQty(computePackTotal(i, pk), i.uom)} total ({Number(i.full_box_grams)} {unitLabel(i.uom)} / pack)
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            className={styles.input}
                            value={val}
                            placeholder={`Net weight (${unitLabel(i.uom)})`}
                            onChange={e => setValues(v => ({ ...v, [i.id]: e.target.value }))}
                            onWheel={e => e.currentTarget.blur()}
                            onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                            onBlur={e => autoSaveItem(i, e.currentTarget.value)}
                          />
                          {val && Number(val) >= 1000 && (
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                              = {formatQty(Number(val), i.uom)} net
                            </div>
                          )}
                        </>
                      )}

                      {prev ? (
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          Opening (prev close {shortDate(prev.date)}): <strong>{formatQty(prev.qty, i.uom)}</strong>
                        </div>
                      ) : (
                        <div style={{ fontSize: '0.78rem', color: 'var(--warning)' }}>
                          🆕 First closing weigh — becomes tomorrow&apos;s opening stock
                        </div>
                      )}

                      {/* Nutella Pastry & Cake Made Today (inside Nutella card) */}
                      {isNutella && nutellaRecipes.length > 0 && (
                        <div style={{
                          marginTop: '0.65rem',
                          padding: '0.65rem 0.75rem',
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border-color)',
                          borderRadius: '8px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.55rem',
                        }}>
                          {nutellaRecipes.map(nr => {
                            const count = Number(prepInputs[nr.code] || 0);
                            const perUnit = nr.ingredients?.[0]?.grams_per_unit || 0;
                            return (
                              <div key={nr.code}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                                  <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                                    {nr.code === 'nutella_injection' ? '💉' : '🎂'} {nr.name} {nr.code === 'nutella_injection' ? 'Filled Today' : 'Made Today'}
                                    {savedPrep.has(nr.code) && <span style={{ color: 'var(--success)', fontSize: '0.78rem', marginLeft: '0.4rem' }}>✓ saved</span>}
                                  </span>
                                  <span style={{ fontSize: '0.75rem', color: perUnit > 0 ? 'var(--text-secondary)' : 'var(--warning)' }}>
                                    {perUnit > 0 ? `${perUnit} g / ${nr.unit_label}` : '⏳ grams not set'}
                                  </span>
                                </div>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min="0"
                                  step="1"
                                  className={styles.input}
                                  value={prepInputs[nr.code] ?? ''}
                                  placeholder={`0 ${nr.unit_label}s`}
                                  onChange={e => setPrepInputs(p => ({ ...p, [nr.code]: e.target.value.replace(/[^0-9]/g, '') }))}
                                  onWheel={e => e.currentTarget.blur()}
                                  onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                                  onBlur={e => autoSavePrep(nr, e.currentTarget.value)}
                                />
                                {count > 0 && perUnit > 0 && (
                                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                                    Accounts for <strong>{formatNetGrams(count * perUnit)}</strong> Nutella poured today
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {toast && <div className={`${styles.toast} ${styles[toast.type]}`}>{toast.message}</div>}
    </div>
  );
}
