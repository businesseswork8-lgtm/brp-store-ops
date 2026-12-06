'use client';

import React, { useCallback, useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import styles from '@/app/(dashboard)/store/store.module.css';
import { useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, addDays, displayDate, isLateNightShift, formatTime, formatDateTime } from '@/lib/dates';
import { BoxEntry, boxEntryEmpty, boxNet, EMPTY_BOX_GRAMS, FULL_BOX_GRAMS } from '@/lib/icecream';
import { Session, CabinetSide, grams, pickDailyTempSpotCheck, repairLateNightBRCounts } from '@/lib/br';
import { StockTabs } from '@/components/store/StockTabs';
import { CabinetPlanogram } from '@/components/store/CabinetPlanogram';

type Flavour = {
  id: string; name: string; tare_grams: number; full_box_grams: number | null;
  cabinet_side?: CabinetSide;
  cabinet_slot?: number | null;
  item_categories: { name: string; sort_order: number };
};
type StaffMember = { id: string; name: string };
const EMPTY: BoxEntry = { unopened: '', openGross: '' };

/** Baskin Robbins: weigh every flavour at opening and at closing. Auto-saves on every item! */
export function BRCount() {
  const { supabase, store, loading: storeLoading } = useActiveStore();
  const [flavours, setFlavours] = useState<Flavour[]>([]);
  const [session, setSession] = useState<Session>('opening');
  const [entries, setEntries] = useState<Record<Session, Record<string, BoxEntry>>>({ opening: {}, closing: {} });
  const [temps, setTemps] = useState<Record<Session, Record<string, string>>>({ opening: {}, closing: {} });
  const [saved, setSaved] = useState<Record<Session, Set<string>>>({ opening: new Set(), closing: new Set() });
  const [savingId, setSavingId] = useState<string | null>(null);
  const [lastNight, setLastNight] = useState<Record<string, number>>({});
  const [lastNightBoxes, setLastNightBoxes] = useState<Record<string, BoxEntry>>({});
  const [todayInward, setTodayInward] = useState<Record<string, { boxes: number; grams: number }>>({});
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [staff, setStaff] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showPlanogram, setShowPlanogram] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const staffRef = useRef(staff);
  staffRef.current = staff;
  const hasInitializedSession = useRef(false);
  const prevStoreIdRef = useRef<string | null>(null);
  const dirtyKeysRef = useRef<Set<string>>(new Set());

  // Pin shift date per store session so counting across 6:00 AM doesn't split one weigh
  const isLateNight = isLateNightShift();
  const [today, setToday] = useState(() => istDate());

  const [lastSavedTimes, setLastSavedTimes] = useState<Record<Session, string | null>>({ opening: null, closing: null });

  const load = useCallback(async () => {
    if (!store) return;
    setLoading(true);
    const storeChanged = prevStoreIdRef.current !== store.id;
    let activeDate = today;
    if (storeChanged) {
      prevStoreIdRef.current = store.id;
      Object.values(debounceTimers.current).forEach(clearTimeout);
      debounceTimers.current = {};
      dirtyKeysRef.current.clear();
      hasInitializedSession.current = false;
      activeDate = istDate();
      setToday(activeDate);
      setStaff('');
      staffRef.current = '';
      setEntries({ opening: {}, closing: {} });
      setTemps({ opening: {}, closing: {} });
      setSaved({ opening: new Set(), closing: new Set() });
    }

    await repairLateNightBRCounts(supabase, store.id);
    const [{ data: st }, { data: rows }, { data: counts }, { data: inwardRows }] = await Promise.all([
      supabase.from('staff_members').select('id, name').eq('store_id', store.id).eq('is_active', true).order('name'),
      supabase.from('items')
        .select('id, name, tare_grams, full_box_grams, cabinet_side, cabinet_slot, item_categories!inner(brand_id, is_flavour, name, sort_order)')
        .eq('is_active', true).eq('item_categories.brand_id', store.brand_id).eq('item_categories.is_flavour', true)
        .order('name'),
      supabase.from('br_flavour_counts').select('item_id, count_date, session, unopened_boxes, open_box_gross, grams, temperature_c, staff_member_id, created_at, updated_at')
        .eq('store_id', store.id).gte('count_date', addDays(activeDate, -1)).lte('count_date', activeDate),
      supabase.from('purchase_orders').select('item_id, boxes, quantity, movement')
        .eq('store_id', store.id).eq('entry_date', activeDate),
    ]);
    const inwardMap: Record<string, { boxes: number; grams: number }> = {};
    (inwardRows || []).forEach(d => {
      if (d.movement === 'out') return;
      const prev = inwardMap[d.item_id] || { boxes: 0, grams: 0 };
      prev.boxes += Number(d.boxes) || 0;
      prev.grams += Number(d.quantity) || 0;
      inwardMap[d.item_id] = prev;
    });
    setTodayInward(inwardMap);
    const list = ((rows || []) as unknown as Flavour[])
      .map(f => ({ ...f, tare_grams: Number(f.tare_grams) || EMPTY_BOX_GRAMS, full_box_grams: f.full_box_grams === null ? null : Number(f.full_box_grams) }))
      .sort((a, b) => a.item_categories.sort_order - b.item_categories.sort_order || a.name.localeCompare(b.name));
    const e: Record<Session, Record<string, BoxEntry>> = { opening: {}, closing: {} };
    const tm: Record<Session, Record<string, string>> = { opening: {}, closing: {} };
    const s: Record<Session, Set<string>> = { opening: new Set(), closing: new Set() };
    const times: Record<Session, string | null> = { opening: null, closing: null };
    const ln: Record<string, number> = {};
    const lnB: Record<string, BoxEntry> = {};
    let savedStaff = '';
    (counts || []).forEach(c => {
      if (c.count_date === activeDate) {
        const ses = c.session as Session;
        e[ses][c.item_id] = { unopened: String(c.unopened_boxes ?? 0), openGross: Number(c.open_box_gross) > 0 ? String(c.open_box_gross) : '' };
        if (c.temperature_c !== null && c.temperature_c !== undefined) {
          tm[ses][c.item_id] = String(c.temperature_c);
        }
        s[ses].add(c.item_id);
        const t = c.updated_at || c.created_at;
        if (t && (!times[ses] || t > (times[ses] as string))) {
          times[ses] = t;
        }
        if (c.staff_member_id && !savedStaff) savedStaff = c.staff_member_id;
      } else if (c.session === 'closing') {
        ln[c.item_id] = Number(c.grams);
        lnB[c.item_id] = { unopened: String(c.unopened_boxes ?? 0), openGross: Number(c.open_box_gross) > 0 ? String(c.open_box_gross) : '' };
      }
    });
    setStaffList(st || []);
    if (savedStaff && !staffRef.current) setStaff(savedStaff);
    else if ((st || []).length === 1 && !staffRef.current) setStaff((st || [])[0].id);
    setFlavours(list);
    setEntries(prev => {
      if (storeChanged) return e;
      const mergedOpen = { ...e.opening };
      const mergedClose = { ...e.closing };
      dirtyKeysRef.current.forEach(key => {
        const [ses, itemId] = key.split(':') as [Session, string];
        if (ses === 'opening' && prev.opening[itemId]) mergedOpen[itemId] = prev.opening[itemId];
        if (ses === 'closing' && prev.closing[itemId]) mergedClose[itemId] = prev.closing[itemId];
      });
      return { opening: mergedOpen, closing: mergedClose };
    });
    setSaved(s);
    setTemps(tm);
    setLastSavedTimes(times);
    setLastNight(ln);
    setLastNightBoxes(lnB);
    // Open the tab that still needs doing only on first load
    if (!hasInitializedSession.current && list.length > 0) {
      hasInitializedSession.current = true;
      setSession(s.opening.size >= list.length ? 'closing' : 'opening');
    }
    setLoading(false);
  }, [supabase, store, today]);

  useEffect(() => { load(); }, [load]);

  const showToast = (message: string, type: 'success' | 'error') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const cur = entries[session];

  // Auto-save a single item to Supabase as soon as entered or on blur (or delete if cleared)
  const autoSaveItem = async (f: Flavour, entryOverride?: BoxEntry, isExplicitBlur = false, tempOverride?: string) => {
    if (!store) return;
    if (isExplicitBlur && debounceTimers.current[f.id]) {
      clearTimeout(debounceTimers.current[f.id]);
      delete debounceTimers.current[f.id];
    }
    const b = entryOverride || cur[f.id] || EMPTY;

    if (boxEntryEmpty(b)) {
      if (saved[session].has(f.id)) {
        setSavingId(f.id);
        try {
          const { error } = await supabase
            .from('br_flavour_counts')
            .delete()
            .eq('store_id', store.id)
            .eq('item_id', f.id)
            .eq('count_date', today)
            .eq('session', session);
          if (error) {
            showToast(`Could not clear ${f.name}: ${error.message}`, 'error');
          } else {
            dirtyKeysRef.current.delete(`${session}:${f.id}`);
            setSaved(prev => {
              const next = new Set(prev[session]);
              next.delete(f.id);
              return { ...prev, [session]: next };
            });
          }
        } finally {
          setSavingId(null);
        }
      }
      return;
    }

    const currentStaff = staffRef.current;
    if (!currentStaff) {
      showToast('Select who is weighing at the top to enable auto-save', 'error');
      return;
    }

    const r = boxNet(f, b, { allowIntegerKg: isExplicitBlur });
    if (r.error || r.grams === null) {
      if (r.error && isExplicitBlur) showToast(r.error, 'error');
      return;
    }

    setSavingId(f.id);
    try {
      const tempStr = tempOverride !== undefined ? tempOverride : (temps[session][f.id] ?? '');
      const tempNum = tempStr.trim() !== '' && !isNaN(Number(tempStr)) ? Number(tempStr) : null;
      const { data: { user } } = await supabase.auth.getUser();
      const { error } = await supabase.from('br_flavour_counts').upsert({
        store_id: store.id,
        item_id: f.id,
        count_date: today,
        session,
        unopened_boxes: Number(b.unopened) || 0,
        open_box_gross: r.grossGrams ?? (Number(b.openGross) || 0),
        grams: r.grams ?? 0,
        temperature_c: tempNum,
        staff_member_id: currentStaff,
        submitted_by_profile_id: user?.id,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'store_id,item_id,count_date,session' });

      if (error) {
        console.error('Auto-save error:', error);
        showToast(
          /row-level security/i.test(error.message)
            ? 'This day is closed for changes. Ask your manager.'
            : `Could not save ${f.name}: ${error.message}`,
          'error'
        );
      } else {
        dirtyKeysRef.current.delete(`${session}:${f.id}`);
        setSaved(prev => ({
          ...prev,
          [session]: new Set([...prev[session], f.id]),
        }));
      }
    } catch (err) {
      console.error(err);
      showToast(`Could not save ${f.name}`, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const setEntry = (f: Flavour, k: keyof BoxEntry, v: string) => {
    const updated = { ...(cur[f.id] || EMPTY), [k]: v };
    dirtyKeysRef.current.add(`${session}:${f.id}`);
    setEntries(x => ({ ...x, [session]: { ...x[session], [f.id]: updated } }));

    // Debounced auto-save (800ms) while typing — never auto-multiply single digits to kg mid-keystroke
    if (debounceTimers.current[f.id]) clearTimeout(debounceTimers.current[f.id]);
    debounceTimers.current[f.id] = setTimeout(() => {
      autoSaveItem(f, updated, false);
    }, 800);
  };

  const setTemp = (f: Flavour, v: string) => {
    setTemps(prev => ({ ...prev, [session]: { ...prev[session], [f.id]: v } }));
    if (debounceTimers.current[f.id]) clearTimeout(debounceTimers.current[f.id]);
    debounceTimers.current[f.id] = setTimeout(() => {
      autoSaveItem(f, cur[f.id] || EMPTY, false, v);
    }, 800);
  };

  const save = async () => {
    if (!store) return;
    if (!staff) { showToast('Please select who is weighing', 'error'); return; }
    const missing = flavours.filter(f => boxEntryEmpty(cur[f.id] || EMPTY));
    if (missing.length) {
      showToast(`Every flavour is needed. ${missing.length} still empty (e.g. ${missing[0].name}). If a flavour has nothing, enter 0 boxes.`, 'error');
      return;
    }
    const rows = [];
    for (const f of flavours) {
      const r = boxNet(f, cur[f.id]);
      if (r.error) { showToast(r.error, 'error'); return; }
      const tempStr = temps[session][f.id] ?? '';
      const tempNum = tempStr.trim() !== '' && !isNaN(Number(tempStr)) ? Number(tempStr) : null;
      rows.push({
        store_id: store.id, item_id: f.id, count_date: today, session,
        unopened_boxes: Number(cur[f.id].unopened) || 0,
        open_box_gross: r.grossGrams ?? (Number(cur[f.id].openGross) || 0),
        grams: r.grams ?? 0,
        temperature_c: tempNum,
        staff_member_id: staff,
      });
    }
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from('br_flavour_counts')
      .upsert(rows.map(r => ({ ...r, submitted_by_profile_id: user?.id, updated_at: new Date().toISOString() })),
        { onConflict: 'store_id,item_id,count_date,session' });
    setSaving(false);
    if (error) {
      showToast(/row-level security/i.test(error.message) ? 'This day is closed for changes. Ask your manager.' : 'Could not save: ' + error.message, 'error');
      return;
    }
    showToast(`${session === 'opening' ? 'Opening' : 'Closing'} weigh saved for ${rows.length} flavours`, 'success');
    load();
  };

  const fillEmptyWithZero = async () => {
    if (!store) return;
    const currentStaff = staffRef.current;
    if (!currentStaff) {
      showToast('Select who is weighing at the top first', 'error');
      return;
    }
    const missing = flavours.filter(f => boxEntryEmpty(cur[f.id] || EMPTY));
    if (!missing.length) {
      showToast('All flavours already have an entry', 'success');
      return;
    }
    const zeroEntry: BoxEntry = { unopened: '0', openGross: '' };
    const updatedCur = { ...cur };
    missing.forEach(f => {
      updatedCur[f.id] = zeroEntry;
    });
    setEntries(x => ({ ...x, [session]: updatedCur }));

    try {
      const { data: { user } } = await supabase.auth.getUser();
      const rows = missing.map(f => ({
        store_id: store.id,
        item_id: f.id,
        count_date: today,
        session,
        unopened_boxes: 0,
        open_box_gross: 0,
        grams: 0,
        staff_member_id: currentStaff,
        submitted_by_profile_id: user?.id,
        updated_at: new Date().toISOString(),
      }));
      const { error } = await supabase.from('br_flavour_counts').upsert(rows, { onConflict: 'store_id,item_id,count_date,session' });
      if (error) {
        showToast('Could not save zero entries: ' + error.message, 'error');
      } else {
        missing.forEach(f => dirtyKeysRef.current.delete(`${session}:${f.id}`));
        setSaved(prev => ({
          ...prev,
          [session]: new Set([...prev[session], ...missing.map(f => f.id)]),
        }));
        showToast(`Marked ${missing.length} unstocked flavour${missing.length > 1 ? 's' : ''} as 0`, 'success');
      }
    } catch (err) {
      console.error(err);
      showToast('Could not save zero entries', 'error');
    }
  };

  if (storeLoading || (loading && store)) return <div className={styles.spinner}></div>;
  if (!store) return <div className={styles.container}>No store is assigned to this login.</div>;

  const term = search.trim().toLowerCase();
  const shown = flavours.filter(f => !term || f.name.toLowerCase().includes(term));
  const ranges = Array.from(new Set(shown.map(f => f.item_categories.name)));
  const filled = flavours.filter(f => !boxEntryEmpty(cur[f.id] || EMPTY)).length;
  const missingCount = flavours.length - filled;
  const total = flavours.reduce((t, f) => {
    const e = cur[f.id];
    if (!e || boxEntryEmpty(e)) return t;
    const r = boxNet(f, e);
    return t + (r.grams || 0);
  }, 0);

  // Detect unexplained opening bulk / stock jumps compared to last night's closing without Stock Inward
  const openingWarnings: Record<string, { type: 'PHANTOM_BULK' | 'OVERNIGHT_GAIN'; message: string }> = {};
  if (session === 'opening') {
    for (const f of flavours) {
      const b = cur[f.id];
      const prevB = lastNightBoxes[f.id];
      if (!b || boxEntryEmpty(b) || !prevB) continue;
      const r = boxNet(f, b);
      if (r.error || r.grams === null) continue;
      const prevUnopened = Number(prevB.unopened) || 0;
      const currUnopened = Number(b.unopened) || 0;
      const boxDiff = currUnopened - prevUnopened;
      const prevGrams = lastNight[f.id] ?? 0;
      const gramDiff = r.grams - prevGrams;
      const inward = todayInward[f.id] || { boxes: 0, grams: 0 };

      if (boxDiff > 0 && inward.boxes < boxDiff) {
        openingWarnings[f.id] = {
          type: 'PHANTOM_BULK',
          message: `Packed bulk jumped ${prevUnopened} → ${currUnopened} (+${boxDiff} box${boxDiff > 1 ? 'es' : ''}) with ${inward.boxes} Stock Inward entered today.`,
        };
      } else if (gramDiff > 100 && inward.grams < gramDiff - 50) {
        openingWarnings[f.id] = {
          type: 'OVERNIGHT_GAIN',
          message: `Opening is +${grams(gramDiff)} higher than last night's closing (${grams(prevGrams)}) without Stock Inward.`,
        };
      }
    }
  }
  const warningFlavours = flavours.filter(f => openingWarnings[f.id]);
  const spotCheckIds = pickDailyTempSpotCheck(flavours, store.id, today, 2);
  const spotCheckFlavours = flavours.filter(f => spotCheckIds.has(f.id));

  return (
    <div className={styles.container}>
      <header className={styles.header} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 className={styles.title}>Ice Cream Weigh</h1>
          <p className={styles.subtitle}>
            Weigh <strong>every flavour</strong> at opening and again at closing · Active Sales Day: <strong>{displayDate(today)}</strong>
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

      <div className={styles.tabs}>
        {(['opening', 'closing'] as Session[]).map(s => (
          <button key={s} className={`${styles.tab} ${session === s ? styles.active : ''}`} onClick={() => setSession(s)}>
            <span>{s === 'opening' ? '🌅 Opening' : '🌙 Closing'} {saved[s].size >= flavours.length && flavours.length ? '✓' : `(${saved[s].size}/${flavours.length})`}</span>
            {lastSavedTimes[s] && (
              <span style={{ fontSize: '0.72rem', opacity: 0.85, fontWeight: 400, marginTop: '0.15rem' }}>
                🕒 {formatTime(lastSavedTimes[s])}
              </span>
            )}
          </button>
        ))}
      </div>

      {lastSavedTimes[session] && (
        <div style={{ padding: '0.6rem 0.9rem', background: 'rgba(0,200,83,0.06)', border: '1px solid rgba(0,200,83,0.2)', borderRadius: '8px', marginBottom: '0.75rem', fontSize: '0.825rem', color: '#81c784', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          🕒 <strong>{session === 'opening' ? 'Opening' : 'Closing'} weigh recorded at {formatDateTime(lastSavedTimes[session])}</strong>
        </div>
      )}

      <div style={{ padding: '0.75rem 1rem', background: 'rgba(0,200,83,0.08)', border: '1px solid rgba(0,200,83,0.25)', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.88rem' }}>
        ⚡ <strong>Auto-save active:</strong> Each flavour automatically saves to the cloud as soon as you type or tap outside the box.
      </div>

      <p className={styles.statusText} style={{ marginBottom: '1rem' }}>
        For each flavour: <strong>Box 1</strong> = how many <strong>packed (sealed) boxes</strong>. <strong>Box 2</strong> = put the <strong>open box / tray</strong> on the scale and type
        exactly what it shows — <strong>with the box or tray</strong>. The app auto-subtracts {EMPTY_BOX_GRAMS} g for ice cream boxes (1 packed = {FULL_BOX_GRAMS} g) and 310 g for roll cake trays (1 packed = 900 g; Iranian Pista Kulfi = 637 g).
        No open box/tray? Leave Box 2 blank. Nothing at all? Enter 0.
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
        <input className={styles.input} style={{ flex: 1, minWidth: 180 }} placeholder="Search flavour…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {/* Helpful 1-click speed shortcut + Cabinet Planogram toggle */}
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', margin: '0.75rem 0 1rem' }}>
        {missingCount > 0 && (
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={fillEmptyWithZero}
            style={{ fontSize: '0.82rem', padding: '0.45rem 0.8rem', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '6px' }}
          >
            ⚡ Set {missingCount} unstocked flavour{missingCount > 1 ? 's' : ''} to 0 boxes
          </button>
        )}
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => setShowPlanogram(v => !v)}
          style={{ fontSize: '0.82rem', padding: '0.45rem 0.8rem', background: showPlanogram ? 'rgba(59,130,246,0.16)' : 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '6px' }}
        >
          🗺️ {showPlanogram ? 'Hide Cabinet Layout' : 'Cabinet Layout (Edit Planogram)'}
        </button>
      </div>

      {showPlanogram && (
        <CabinetPlanogram
          supabase={supabase}
          flavours={flavours}
          spotCheckIds={spotCheckIds}
          onUpdated={load}
        />
      )}

      {session === 'opening' && warningFlavours.length > 0 && (
        <div
          style={{
            padding: '0.85rem 1rem',
            background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            borderRadius: '8px',
            marginBottom: '1rem',
            fontSize: '0.88rem',
            color: 'var(--text-primary)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
            <strong style={{ color: '#ef4444' }}>
              🚨 Stock Continuity Warning ({warningFlavours.length} flavour{warningFlavours.length > 1 ? 's' : ''})
            </strong>
            <Link
              href="/store/deliveries"
              style={{
                fontSize: '0.8rem',
                padding: '0.3rem 0.65rem',
                borderRadius: '6px',
                background: 'rgba(239, 68, 68, 0.16)',
                color: '#fca5a5',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                textDecoration: 'none',
                fontWeight: 600,
              }}
            >
              + Enter Stock Inward →
            </Link>
          </div>
          <p style={{ margin: '0 0 0.4rem', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
            New packed bulk or extra stock appeared in Opening compared to last night&apos;s Closing without a Stock Inward entry. Please enter Stock Inward first or verify the weigh:
          </p>
          <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            {warningFlavours.map(f => (
              <li key={f.id}>
                <strong>{f.name}:</strong> {openingWarnings[f.id].message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {spotCheckFlavours.length > 0 && (
        <div
          style={{
            padding: '0.75rem 1rem',
            background: 'rgba(59, 130, 246, 0.08)',
            border: '1px solid rgba(59, 130, 246, 0.3)',
            borderRadius: '8px',
            marginBottom: '1rem',
            fontSize: '0.85rem',
          }}
        >
          <strong>🌡️ Today&apos;s Temperature Spot-Check ({spotCheckFlavours.length} flavours):</strong>{' '}
          <span style={{ color: 'var(--text-secondary)' }}>
            Please record °C on these flavours —{' '}
            {spotCheckFlavours.map(f => `${f.name} (${f.cabinet_side === 'left' ? 'Left' : 'Right'})`).join(', ')}.
          </span>
        </div>
      )}

      {flavours.length === 0 && <p className={styles.statusText}>No flavours set up yet — ask your manager.</p>}

      <div className={styles.formContainer}>
        {ranges.map(rg => (
          <div key={rg} className={styles.categorySection}>
            <h2 className={styles.categoryHeader}>{rg}</h2>
            <div className={styles.itemGrid}>
              {shown.filter(f => f.item_categories.name === rg).map(f => {
                const b = cur[f.id] || EMPTY;
                const r = boxEntryEmpty(b) ? null : boxNet(f, b);
                const isItemSaved = saved[session].has(f.id);
                const isItemSaving = savingId === f.id;
                const warn = openingWarnings[f.id];
                return (
                  <div
                    key={f.id}
                    className={styles.itemRow}
                    style={warn ? { border: '1px solid rgba(239, 68, 68, 0.55)', background: 'rgba(239, 68, 68, 0.05)' } : undefined}
                  >
                    <div className={styles.itemInfo}>
                      <span className={styles.itemName}>
                        {f.name}
                        {isItemSaving ? (
                          <span style={{ fontSize: '0.75rem', color: 'var(--accent-primary)', marginLeft: '0.5rem' }}>saving…</span>
                        ) : isItemSaved ? (
                          <span style={{ fontSize: '0.75rem', color: 'var(--success)', marginLeft: '0.5rem' }}>✓ auto-saved</span>
                        ) : null}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.75rem', color: 'var(--text-secondary)', flex: '1 1 95px', minWidth: 95, maxWidth: 130 }}>
                        Packed boxes
                        <input type="number" inputMode="numeric" min="0" step="1" className={styles.input}
                          style={{ padding: '0.6rem 0.75rem' }}
                          value={b.unopened} placeholder="0" aria-label={`${f.name} packed boxes`}
                          onChange={e => setEntry(f, 'unopened', e.target.value.replace(/[^0-9]/g, ''))}
                          onWheel={e => e.currentTarget.blur()}
                          onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                          onBlur={() => autoSaveItem(f, cur[f.id] || EMPTY, true)} />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.75rem', color: 'var(--text-secondary)', flex: '2 1 140px', minWidth: 140 }}>
                        Open box on scale (g or kg, with box)
                        <input type="number" inputMode="decimal" min="0" step="any" className={styles.input}
                          style={{ padding: '0.6rem 0.75rem' }}
                          value={b.openGross} placeholder="e.g. 1450 or 1.45" aria-label={`${f.name} open box weight with box`}
                          onChange={e => setEntry(f, 'openGross', e.target.value.replace(/[^0-9.]/g, ''))}
                          onWheel={e => e.currentTarget.blur()}
                          onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                          onBlur={() => autoSaveItem(f, cur[f.id] || EMPTY, true)} />
                      </label>
                      {spotCheckIds.has(f.id) && (
                        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.75rem', color: '#93c5fd', flex: '1 1 95px', minWidth: 95, maxWidth: 120 }}>
                          🌡️ Temp (°C)
                          <input type="number" inputMode="decimal" step="0.1" className={styles.input}
                            style={{ padding: '0.6rem 0.75rem', borderColor: 'rgba(59, 130, 246, 0.45)' }}
                            value={temps[session][f.id] ?? ''} placeholder="e.g. -14" aria-label={`${f.name} temperature in celsius`}
                            onChange={e => setTemp(f, e.target.value.replace(/[^0-9.-]/g, ''))}
                            onWheel={e => e.currentTarget.blur()}
                            onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }}
                            onBlur={() => autoSaveItem(f, cur[f.id] || EMPTY, true, temps[session][f.id] ?? '')} />
                        </label>
                      )}
                    </div>
                    <div style={{ fontSize: '0.85rem', color: r?.error ? 'var(--danger)' : 'var(--text-secondary)' }}>
                      {r?.error || (r ? `= ${grams(r.grams)}` : '')}
                      {session === 'opening' && lastNight[f.id] !== undefined && !r?.error ? `${r ? ' · ' : ''}last night ${grams(lastNight[f.id])}${lastNightBoxes[f.id] ? ` (${Number(lastNightBoxes[f.id].unopened) || 0} packed)` : ''}` : ''}
                    </div>
                    {warn && (
                      <div style={{ marginTop: '0.35rem', padding: '0.45rem 0.65rem', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.35)', fontSize: '0.8rem', color: '#fca5a5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span>⚠️ {warn.message}</span>
                        <Link href="/store/deliveries" style={{ color: '#fff', textDecoration: 'underline', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          Add Inward
                        </Link>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {flavours.length > 0 && (
        <div className={styles.submitArea}>
          <p className={styles.statusText}>{filled} of {flavours.length} flavours entered · total {grams(total)}</p>
          <button className={styles.button} onClick={save} disabled={saving}>
            {saving ? 'Saving…' : `Save / Confirm ${session === 'opening' ? 'Opening' : 'Closing'} Weigh`}
          </button>
        </div>
      )}
      {toast && <div className={`${styles.toast} ${styles[toast.type]}`}>{toast.message}</div>}
    </div>
  );
}
