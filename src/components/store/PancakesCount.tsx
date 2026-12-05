'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import styles from '@/app/(dashboard)/store/store.module.css';
import { useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, addDays, displayDate, isLateNightShift } from '@/lib/dates';
import { StockTabs } from '@/components/store/StockTabs';
import { PancakePrepRecipe, formatNetGrams } from '@/lib/pancakes';

type TrackedItem = {
  id: string;
  name: string;
  uom: string;
  rista_unit: string | null;
  stock_group: string | null;
};

type StaffMember = { id: string; name: string };

/**
 * 99 Pancakes daily net-weight stock count:
 * - Staff enter NET weight in grams directly (container weight already subtracted by staff).
 * - Nutella card includes a dedicated "Nutella Cakes Made Today" input.
 * - Batter Prep section logs Waffle Batter & Pancake Batter (incl. Crepes) batches made today.
 * - Items list is fully dynamic (admin can add/remove daily tracked items anytime).
 */
export function PancakesCount() {
  const { supabase, store, loading: storeLoading } = useActiveStore();
  const [items, setItems] = useState<TrackedItem[]>([]);
  const [recipes, setRecipes] = useState<PancakePrepRecipe[]>([]);
  const [lastCount, setLastCount] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [savedToday, setSavedToday] = useState<Set<string>>(new Set());
  const [prepValues, setPrepValues] = useState<Record<string, string>>({});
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
    setTimeout(() => setToast(null), 4000);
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
      setPrepValues({});
      setSavedToday(new Set());
      setSavedPrep(new Set());
    }

    const [{ data: st }, { data: itemRows }, { data: counts }, { data: recipeRows }, { data: prepRows }] = await Promise.all([
      supabase.from('staff_members').select('id, name').eq('store_id', store.id).eq('is_active', true).order('name'),
      supabase.from('items')
        .select('id, name, uom, rista_unit, stock_group, item_categories!inner(brand_id)')
        .eq('is_active', true)
        .eq('count_frequency', 'daily')
        .eq('item_categories.brand_id', store.brand_id)
        .order('name'),
      supabase.from('stock_counts')
        .select('item_id, count_date, quantity, staff_member_id')
        .eq('store_id', store.id)
        .gte('count_date', addDays(activeDate, -62))
        .order('count_date', { ascending: false })
        .limit(5000),
      supabase.from('pancake_prep_recipes')
        .select('id, brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients')
        .eq('brand_id', store.brand_id)
        .order('code'),
      supabase.from('daily_prep_logs')
        .select('recipe_code, quantity, staff_member_id')
        .eq('store_id', store.id)
        .eq('entry_date', activeDate),
    ]);

    const list = (itemRows || []) as unknown as TrackedItem[];
    const last: Record<string, string> = {};
    const vals: Record<string, string> = {};
    const done = new Set<string>();
    let savedStaff = '';

    (counts || []).forEach(c => {
      if (!last[c.item_id]) last[c.item_id] = c.count_date;
      if (c.count_date === activeDate) {
        vals[c.item_id] = String(Number(c.quantity));
        done.add(c.item_id);
        if (c.staff_member_id && !savedStaff) savedStaff = c.staff_member_id;
      }
    });

    const pVals: Record<string, string> = {};
    const pDone = new Set<string>();
    (prepRows || []).forEach(p => {
      pVals[p.recipe_code] = String(Number(p.quantity));
      pDone.add(p.recipe_code);
      if (p.staff_member_id && !savedStaff) savedStaff = p.staff_member_id;
    });

    setStaffList(st || []);
    if (savedStaff && !staffRef.current) setStaff(savedStaff);
    else if ((st || []).length === 1 && !staffRef.current) setStaff((st || [])[0].id);

    setItems(list);
    setRecipes(((recipeRows || []) as unknown as PancakePrepRecipe[]).map(r => ({
      ...r,
      output_grams_per_unit: Number(r.output_grams_per_unit) || 0,
      ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
    })));
    setLastCount(last);
    setValues(vals);
    setSavedToday(done);
    setPrepValues(pVals);
    setSavedPrep(pDone);
    setLoading(false);
  }, [supabase, store, today]);

  useEffect(() => { load(); }, [load]);

  const autoSaveItem = async (item: TrackedItem, valOverride?: string) => {
    if (!store) return;
    const raw = (valOverride !== undefined ? valOverride : values[item.id] ?? '').trim();

    if (!raw) {
      if (savedToday.has(item.id)) {
        const { error } = await supabase
          .from('stock_counts')
          .delete()
          .eq('store_id', store.id)
          .eq('item_id', item.id)
          .eq('count_date', today);
        if (error) {
          showToast(`Could not clear ${item.name}: ${error.message}`, 'error');
        } else {
          setSavedToday(prev => {
            const next = new Set(prev);
            next.delete(item.id);
            return next;
          });
        }
      }
      return;
    }

    if (!staffRef.current) {
      showToast('Select who is counting at the top first', 'error');
      return;
    }

    const num = Number(raw);
    if (isNaN(num) || num < 0) {
      showToast(`Check the net weight for ${item.name}`, 'error');
      return;
    }

    const { data: { user } } = await supabase.auth.getUser();
    const isFirstCount = !lastCount[item.id] || lastCount[item.id] === today;
    const { error } = await supabase.from('stock_counts').upsert({
      store_id: store.id,
      item_id: item.id,
      count_date: today,
      quantity: num, // stored directly in grams (net weight)
      kind: isFirstCount ? 'starting' : 'count',
      staff_member_id: staffRef.current,
      submitted_by_profile_id: user?.id,
    }, { onConflict: 'store_id,item_id,count_date' });

    if (error) {
      showToast(
        /row-level security/i.test(error.message)
          ? 'This day is closed for changes. Ask your manager.'
          : `Could not save ${item.name}: ${error.message}`,
        'error'
      );
    } else {
      setSavedToday(prev => new Set([...prev, item.id]));
    }
  };

  const autoSavePrep = async (recipeCode: string, valOverride?: string) => {
    if (!store) return;
    const raw = (valOverride !== undefined ? valOverride : prepValues[recipeCode] ?? '').trim();

    if (!raw || Number(raw) === 0) {
      if (savedPrep.has(recipeCode)) {
        const { error } = await supabase
          .from('daily_prep_logs')
          .delete()
          .eq('store_id', store.id)
          .eq('recipe_code', recipeCode)
          .eq('entry_date', today);
        if (error) {
          showToast(`Could not clear prep log: ${error.message}`, 'error');
        } else {
          setSavedPrep(prev => {
            const next = new Set(prev);
            next.delete(recipeCode);
            return next;
          });
        }
      }
      return;
    }

    if (!staffRef.current) {
      showToast('Select who is counting at the top first', 'error');
      return;
    }

    const num = Number(raw);
    if (isNaN(num) || num < 0) {
      showToast('Enter a valid non-negative number', 'error');
      return;
    }

    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from('daily_prep_logs').upsert({
      store_id: store.id,
      recipe_code: recipeCode,
      entry_date: today,
      quantity: num,
      staff_member_id: staffRef.current,
      submitted_by_profile_id: user?.id,
    }, { onConflict: 'store_id,recipe_code,entry_date' });

    if (error) {
      showToast(
        /row-level security/i.test(error.message)
          ? 'This day is closed for changes. Ask your manager.'
          : `Could not save prep log: ${error.message}`,
        'error'
      );
    } else {
      setSavedPrep(prev => new Set([...prev, recipeCode]));
    }
  };

  const saveAll = async () => {
    if (!store) return;
    if (!staff) { showToast('Please select who is counting', 'error'); return; }

    const filledItems = items.filter(i => (values[i.id] ?? '').trim() !== '');
    for (const i of filledItems) {
      const n = Number(values[i.id]);
      if (isNaN(n) || n < 0) { showToast(`Check the net weight for ${i.name}`, 'error'); return; }
    }

    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();

    if (filledItems.length > 0) {
      const { error } = await supabase.from('stock_counts').upsert(
        filledItems.map(i => ({
          store_id: store.id,
          item_id: i.id,
          count_date: today,
          quantity: Number(values[i.id]),
          kind: !lastCount[i.id] || lastCount[i.id] === today ? 'starting' : 'count',
          staff_member_id: staff,
          submitted_by_profile_id: user?.id,
        })),
        { onConflict: 'store_id,item_id,count_date' }
      );
      if (error) {
        setSaving(false);
        showToast(/row-level security/i.test(error.message) ? 'This day is closed for changes. Ask your manager.' : 'Could not save: ' + error.message, 'error');
        return;
      }
    }

    const filledPreps = recipes.filter(r => (prepValues[r.code] ?? '').trim() !== '' && Number(prepValues[r.code]) > 0);
    if (filledPreps.length > 0) {
      const { error } = await supabase.from('daily_prep_logs').upsert(
        filledPreps.map(r => ({
          store_id: store.id,
          recipe_code: r.code,
          entry_date: today,
          quantity: Number(prepValues[r.code]),
          staff_member_id: staff,
          submitted_by_profile_id: user?.id,
        })),
        { onConflict: 'store_id,recipe_code,entry_date' }
      );
      if (error) {
        setSaving(false);
        showToast('Could not save prep logs: ' + error.message, 'error');
        return;
      }
    }

    setSaving(false);
    showToast(`Saved ${filledItems.length} item count${filledItems.length === 1 ? '' : 's'} & ${filledPreps.length} prep log${filledPreps.length === 1 ? '' : 's'}`, 'success');
    load();
  };

  if (storeLoading || (loading && store)) return <div className={styles.spinner}></div>;
  if (!store) return <div className={styles.container}>No store is assigned to this login.</div>;

  const nutellaRecipes = recipes.filter(r => r.code === 'nutella_pastry' || r.code === 'nutella_cake');
  const batterRecipes = recipes.filter(r => r.code === 'waffle_batter' || r.code === 'pancake_batter');

  const shown = items.filter(i =>
    !search.trim() || i.name.toLowerCase().includes(search.trim().toLowerCase())
  );

  const rawItems = shown.filter(i => i.stock_group !== 'Prepared Batter');
  const batterItems = shown.filter(i => i.stock_group === 'Prepared Batter');

  const renderItemCard = (i: TrackedItem) => {
    const isNutella = i.name.toLowerCase().includes('nutella');
    const isFirstCount = !lastCount[i.id] || lastCount[i.id] === today;

    return (
      <div key={i.id} className={styles.itemRow}>
        <div className={styles.itemInfo}>
          <span className={styles.itemName}>
            {i.name}
            {savedToday.has(i.id) && (
              <span style={{ color: 'var(--success)', fontSize: '0.8rem', marginLeft: '0.5rem' }}>✓ saved</span>
            )}
          </span>
          <span className={styles.badge}>net g</span>
        </div>

        <input
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          className={styles.input}
          value={values[i.id] ?? ''}
          placeholder="Net weight in grams"
          aria-label={`${i.name} net weight in grams`}
          onChange={e => setValues(v => ({ ...v, [i.id]: e.target.value }))}
          onWheel={e => e.currentTarget.blur()}
          onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
          onBlur={e => autoSaveItem(i, e.currentTarget.value)}
        />

        {values[i.id] && Number(values[i.id]) >= 1000 && (
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            = {formatNetGrams(Number(values[i.id]))} net
          </div>
        )}

        {isFirstCount && (
          <div style={{ fontSize: '0.8rem', color: 'var(--warning)' }}>
            🆕 Opening weight (first day tracked)
          </div>
        )}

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
              const count = Number(prepValues[nr.code] || 0);
              const perUnit = nr.ingredients?.[0]?.grams_per_unit || 0;
              return (
                <div key={nr.code}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                    <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                      🎂 {nr.name} Made Today
                      {savedPrep.has(nr.code) && (
                        <span style={{ color: 'var(--success)', fontSize: '0.78rem', marginLeft: '0.4rem' }}>✓ saved</span>
                      )}
                    </span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                      {perUnit} g / {nr.unit_label}
                    </span>
                  </div>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    className={styles.input}
                    value={prepValues[nr.code] ?? ''}
                    placeholder={`0 ${nr.unit_label}s`}
                    aria-label={`${nr.name} made today`}
                    onChange={e => setPrepValues(p => ({ ...p, [nr.code]: e.target.value.replace(/[^0-9]/g, '') }))}
                    onWheel={e => e.currentTarget.blur()}
                    onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                    onBlur={e => autoSavePrep(nr.code, e.currentTarget.value)}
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
  };

  return (
    <div className={styles.container}>
      <header className={styles.header} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 className={styles.title}>🥞 99 Pancakes Daily Stock</h1>
          <p className={styles.subtitle}>
            Active Sales Day: <strong>{displayDate(today)}</strong> · Enter <strong>net weight in grams</strong> (subtract container weight before entering).
            {isLateNight && (
              <span style={{ display: 'block', color: 'var(--warning)', marginTop: '0.25rem', fontWeight: 500 }}>
                🌙 Post-midnight closing shift: Recording counts for {displayDate(today)} ({today})
              </span>
            )}
          </p>
        </div>
        <Link href="/store" className={styles.backLink}>← Back</Link>
      </header>

      <StockTabs />

      <div className={styles.controls} style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        <select className={styles.select} value={staff} onChange={e => setStaff(e.target.value)}>
          <option value="">Who is counting?</option>
          {staffList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input
          className={styles.input}
          style={{ flex: 1, minWidth: 180 }}
          placeholder="Search tracked item…"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </div>

      {/* Batter Prep Section (Option 1) */}
      {batterRecipes.length > 0 && !search.trim() && (
        <div className={styles.categorySection} style={{ marginBottom: '1.25rem' }}>
          <h2 className={styles.categoryHeader}>🥣 Batter Prepared Today (Batches)</h2>
          <p className={styles.statusText} style={{ marginBottom: '0.75rem' }}>
            Enter how many batches were prepared today. This automatically deducts <strong>Miracle Premix, Oil &amp; Butter</strong> and adds to batter stock.
          </p>
          <div className={styles.itemGrid}>
            {batterRecipes.map(r => {
              const qty = Number(prepValues[r.code] || 0);
              return (
                <div key={r.code} className={styles.itemRow}>
                  <div className={styles.itemInfo}>
                    <span className={styles.itemName}>
                      {r.name}
                      {savedPrep.has(r.code) && (
                        <span style={{ color: 'var(--success)', fontSize: '0.8rem', marginLeft: '0.5rem' }}>✓ saved</span>
                      )}
                    </span>
                    <span className={styles.badge}>{r.unit_label}es</span>
                  </div>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.5"
                    className={styles.input}
                    value={prepValues[r.code] ?? ''}
                    placeholder={`Number of ${r.unit_label}es made`}
                    aria-label={`${r.name} batches made today`}
                    onChange={e => setPrepValues(p => ({ ...p, [r.code]: e.target.value }))}
                    onWheel={e => e.currentTarget.blur()}
                    onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                    onBlur={e => autoSavePrep(r.code, e.currentTarget.value)}
                  />
                  {qty > 0 && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                      +{formatNetGrams(qty * r.output_grams_per_unit)} batter · uses{' '}
                      {r.ingredients.map(ing => `${ing.item_name} ${formatNetGrams(qty * ing.grams_per_unit)}`).join(', ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {shown.length === 0 ? (
        <p className={styles.statusText}>
          No daily tracked items found. Add or enable items on the Items page.
        </p>
      ) : (
        <div className={styles.formContainer}>
          {rawItems.length > 0 && (
            <div className={styles.categorySection}>
              <h2 className={styles.categoryHeader}>📦 Tracked Ingredients (Net Weight in Grams)</h2>
              <div className={styles.itemGrid}>{rawItems.map(renderItemCard)}</div>
            </div>
          )}

          {batterItems.length > 0 && (
            <div className={styles.categorySection}>
              <h2 className={styles.categoryHeader}>🥣 Prepared Batters Closing Weight (Net Grams)</h2>
              <div className={styles.itemGrid}>{batterItems.map(renderItemCard)}</div>
            </div>
          )}
        </div>
      )}

      {shown.length > 0 && (
        <div className={styles.submitArea}>
          <button className={styles.button} onClick={saveAll} disabled={saving}>
            {saving ? 'Saving…' : 'Save Daily Stock'}
          </button>
        </div>
      )}

      {toast && <div className={`${styles.toast} ${styles[toast.type]}`}>{toast.message}</div>}
    </div>
  );
}
