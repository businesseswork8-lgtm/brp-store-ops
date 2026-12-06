'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import styles from './flavours.module.css';
import { BRSettings } from './BRSettings';
import { CabinetPlanogram } from '@/components/store/CabinetPlanogram';

type Tier = { id: string; name: string; sort_order: number; bulk_price: number };
type Flavour = {
  id: string;
  code: string | null;
  name: string;
  sub_category: string | null;
  is_new: boolean;
  is_active: boolean;
  category_id: string;
  full_box_grams: number | null;
  tasting_allowance_grams: number;
  allowance_percent?: number | null;
  tare_grams: number;
  rista_names: string;
  cabinet_side?: 'left' | 'right' | null;
  cabinet_slot?: number | null;
};
type Tab = 'sizes' | 'flavours' | 'matching';
const TABS: { id: Tab; label: string }[] = [
  { id: 'sizes', label: '⚖️ Scoop & pack grams' },
  { id: 'flavours', label: '🍨 Flavours: box weight & tasting' },
  { id: 'matching', label: '🔗 Rista sales matching' },
];

const SUB_CATEGORIES = ['Fruits', 'Classics & Nuts', 'Chocolates'];
const BR_BRAND_ID = '22222222-2222-2222-2222-222222222222';
import { EMPTY_BOX_GRAMS, FULL_BOX_GRAMS } from "@/lib/icecream";

export function FlavoursContent({ initialTab }: { initialTab?: Tab }) {
  return <FlavoursPage initialTab={initialTab} />;
}

export default function FlavoursPage({ initialTab }: { initialTab?: Tab }) {
  const [supabase] = useState(() => createClient());
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [flavours, setFlavours] = useState<Flavour[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [priceEdits, setPriceEdits] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [showPlanogram, setShowPlanogram] = useState(false);
  const [form, setForm] = useState({ name: '', category_id: '', sub_category: SUB_CATEGORIES[0], is_new: true });
  const [tab, setTab] = useState<Tab>(initialTab || 'flavours');
  const [allowEdits, setAllowEdits] = useState<Record<string, string>>({});
  const [namesEdits, setNamesEdits] = useState<Record<string, string>>({});
  const [nameEdits, setNameEdits] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);

  const notify = (text: string, ok = true) => {
    setToast({ text, ok });
    setTimeout(() => setToast(null), 3000);
  };

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    const [{ data: prof }, { data: tierRows }] = await Promise.all([
      supabase.from('profiles').select('role, can_edit').eq('id', user?.id || '').single(),
      supabase.from('item_categories').select('id, name, sort_order, bulk_price')
        .eq('brand_id', BR_BRAND_ID).eq('is_flavour', true).order('sort_order'),
    ]);
    const tierList = (tierRows || []) as Tier[];
    const { data: flavourRows } = tierList.length
      ? await supabase.from('items')
          .select('id, code, name, sub_category, is_new, is_active, category_id, full_box_grams, tasting_allowance_grams, allowance_percent, tare_grams, rista_names, cabinet_side, cabinet_slot')
          .in('category_id', tierList.map(t => t.id))
          .order('name')
      : { data: [] };

    setCanEdit(prof?.role === 'super_admin' || (prof?.role === 'admin' && Boolean(prof?.can_edit)));
    setIsSuperAdmin(prof?.role === 'super_admin');
    setTiers(tierList.map(t => ({ ...t, bulk_price: Number(t.bulk_price || 0) })));
    setFlavours(((flavourRows || []) as Array<Flavour & { rista_names?: string | string[] | null }>).map(f => ({
      ...f,
      rista_names: Array.isArray(f.rista_names) ? f.rista_names.join(', ') : (f.rista_names || ''),
    })));
    setForm(f => ({ ...f, category_id: f.category_id || tierList[0]?.id || '' }));
    setLoading(false);
  }, [supabase]);

  useEffect(() => { load(); }, [load]);

  const nextCode = useMemo(() => {
    const selectedCat = tiers.find(c => c.id === form.category_id);
    const prefix = selectedCat?.name.toLowerCase().includes('roll cake') ? 'RC' : 'FLV';
    const max = flavours.reduce((m, f) => {
      if (!(f.code || '').startsWith(`${prefix}-`)) return m;
      const n = parseInt((f.code || '').replace(/\D/g, ''), 10);
      return isNaN(n) ? m : Math.max(m, n);
    }, 0);
    return `${prefix}-${String(max + 1).padStart(3, '0')}`;
  }, [flavours, tiers, form.category_id]);

  const saveCabinetSide = async (f: Flavour, side: 'left' | 'right' | null) => {
    const { error } = await supabase.from('items').update({ cabinet_side: side }).eq('id', f.id);
    if (error) { notify('Could not save cabinet side: ' + error.message, false); return; }
    setFlavours(prev => prev.map(x => x.id === f.id ? { ...x, cabinet_side: side } : x));
    notify(`${f.name}: ${side === 'left' ? 'Left Side' : side === 'right' ? 'Right Side' : 'Not in cabinet'}`);
  };

  const addFlavour = async () => {
    const name = form.name.trim();
    if (!name || !form.category_id) { notify('Enter a flavour name and pick a range', false); return; }
    if (flavours.some(f => f.name.toLowerCase() === name.toLowerCase())) {
      notify('This flavour already exists — use "Bring back" if it was removed', false);
      return;
    }
    const selectedCat = tiers.find(c => c.id === form.category_id);
    const isRollCake = selectedCat?.name.toLowerCase().includes('roll cake') ?? false;
    setSaving(true);
    const { error } = await supabase.from('items').insert({
      category_id: form.category_id,
      code: nextCode,
      name,
      sub_category: form.sub_category,
      is_new: form.is_new,
      uom: 'grams',
      purchase_unit_name: isRollCake ? 'Box' : 'Tub',
      purchase_unit_qty: 1,
      is_daily_tracked: true,
      is_active: true,
      tare_grams: isRollCake ? 310 : EMPTY_BOX_GRAMS,
      full_box_grams: isRollCake ? 900 : FULL_BOX_GRAMS,
    });
    setSaving(false);
    if (error) { notify('Could not add: ' + error.message, false); return; }
    setForm(f => ({ ...f, name: '' }));
    notify(`${name} added`);
    load();
  };

  const setActive = async (f: Flavour, active: boolean) => {
    if (!active && !confirm(`Remove "${f.name}"? Staff will no longer see it in Stock Count. Past records are kept.`)) return;
    const { error } = await supabase.from('items').update({ is_active: active }).eq('id', f.id);
    if (error) { notify('Could not update: ' + error.message, false); return; }
    notify(active ? `${f.name} is back` : `${f.name} removed`);
    load();
  };

  const saveRistaNames = async (f: Flavour) => {
    const v = (namesEdits[f.id] ?? '').trim();
    const { error } = await supabase.from('items').update({ rista_names: v }).eq('id', f.id);
    if (error) { notify('Could not save: ' + error.message, false); return; }
    setNamesEdits(e => { const n = { ...e }; delete n[f.id]; return n; });
    notify(`${f.name}: Rista names saved`);
    load();
  };

  const saveName = async (f: Flavour) => {
    const v = (nameEdits[f.id] ?? '').trim();
    const clear = () => {
      setNameEdits(e => { const n = { ...e }; delete n[f.id]; return n; });
      setEditingId(null);
    };
    if (!v || v === f.name) { clear(); return; }
    if (flavours.some(o => o.id !== f.id && o.name.toLowerCase() === v.toLowerCase())) {
      notify('Another flavour already has this name', false);
      return;
    }
    const { error } = await supabase.from('items').update({ name: v }).eq('id', f.id);
    if (error) { notify('Could not rename: ' + error.message, false); return; }
    clear();
    notify(`Renamed to ${v}`);
    load();
  };

  const getFlavourAllowancePct = (f: { allowance_percent?: number | null; tasting_allowance_grams?: number | null }): number => {
    if (f.allowance_percent !== null && f.allowance_percent !== undefined) return Number(f.allowance_percent);
    const legacy = Number(f.tasting_allowance_grams ?? 0);
    return legacy > 0 ? legacy : 5;
  };

  const saveAllowance = async (f: Flavour) => {
    const raw = (allowEdits[f.id] ?? '').trim();
    const pct = raw === '' ? 5 : Number(raw);
    if (isNaN(pct) || pct < 0 || pct > 100) { notify('Allowance must be a valid percentage (0–100%)', false); return; }
    
    // Save to both allowance_percent and tasting_allowance_grams for backward/forward compatibility
    const { error } = await supabase.from('items').update({
      allowance_percent: pct,
      tasting_allowance_grams: pct,
    }).eq('id', f.id);

    if (error) {
      // If allowance_percent doesn't exist yet on DB, fallback to updating tasting_allowance_grams
      const { error: err2 } = await supabase.from('items').update({ tasting_allowance_grams: pct }).eq('id', f.id);
      if (err2) { notify('Could not save: ' + err2.message, false); return; }
    }
    setAllowEdits(e => { const n = { ...e }; delete n[f.id]; return n; });
    notify(`${f.name}: allowance set to ${pct}% of sales`);
    load();
  };

  const toggleNew = async (f: Flavour) => {
    const { error } = await supabase.from('items').update({ is_new: !f.is_new }).eq('id', f.id);
    if (error) notify('Could not update: ' + error.message, false);
    else load();
  };

  if (loading) return <div className={styles.container}>Loading flavours…</div>;

  const term = search.trim().toLowerCase();
  const visible = flavours.filter(f =>
    (showRemoved ? !f.is_active : f.is_active) && (!term || f.name.toLowerCase().includes(term) || (f.code || '').toLowerCase().includes(term)));
  const activeCount = flavours.filter(f => f.is_active).length;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Ice Cream Setup</h1>
          <p className={styles.subtitle}>
            {activeCount} flavours weighed at opening and closing. Stock is in grams: actual weighed sealed bulks (fallback {FULL_BOX_GRAMS} g) + open box on scale − {EMPTY_BOX_GRAMS} g.
            Tasting allowance = % of POS sales (min 20 g/day for ice cream; 10 g when sold for Roll Cake) a flavour may be short before it shows as <strong>Over</strong>.
          </p>
        </div>
      </div>

      {!canEdit && (
        <div className={styles.notice}>View only. Ask the Super Admin to switch on “Allowed to edit” to add or remove flavours.</div>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0 0 1.25rem' }}>
        {TABS.map(t => (
          <button key={t.id} className={tab === t.id ? styles.primary : styles.secondary} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {tab === 'sizes' && (
        <>
          <BRSettings part="sizes" canEdit={canEdit} onChanged={load}
            currentTares={flavours.filter(f => f.is_active).map(f => Number(f.tare_grams))}
            flavours={flavours.filter(f => f.is_active).map(f => ({ id: f.id, name: f.name }))} />
          <div className={styles.card}>
            <h2 className={styles.tierTitle}>
              Category Bulk Prices <span className={styles.count}>Full bulk price (₹) · Super Admin only</span>
            </h2>
            <p className={styles.subtitle} style={{ marginTop: 0 }}>
              Used to calculate daily closing stock value (full bulks + proportional open bulk weight).
            </p>
            <div className={styles.formGrid}>
              {tiers.map(t => (
                <label key={t.id} className={styles.field}>
                  {t.name}
                  {isSuperAdmin ? (
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={priceEdits[t.id] ?? String(t.bulk_price ?? 0)}
                      onChange={e => setPriceEdits(prev => ({ ...prev, [t.id]: e.target.value }))}
                    />
                  ) : (
                    <span style={{ padding: '0.45rem 0', fontWeight: 600 }}>₹{Number(t.bulk_price ?? 0).toLocaleString('en-IN')}</span>
                  )}
                </label>
              ))}
            </div>
            {isSuperAdmin && Object.keys(priceEdits).length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <button
                  className={styles.primary}
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    let errMsg: string | null = null;
                    for (const [id, val] of Object.entries(priceEdits)) {
                      const numVal = Math.max(0, Number(val) || 0);
                      const { error } = await supabase.from('item_categories').update({ bulk_price: numVal }).eq('id', id);
                      if (error) { errMsg = error.message; break; }
                    }
                    setSaving(false);
                    if (errMsg) { notify(errMsg, false); return; }
                    setPriceEdits({});
                    notify('Category bulk prices saved');
                    load();
                  }}
                >
                  Save bulk prices
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'flavours' && <>
      {canEdit && (
        <div className={styles.card}>
          <h2 className={styles.tierTitle}>Add a flavour <span className={styles.count}>Code {nextCode}</span></h2>
          <div className={styles.formGrid}>
            <label className={styles.field}>
              Flavour name
              <input value={form.name} placeholder="e.g. Belgian Bliss"
                onChange={e => setForm({ ...form, name: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter') addFlavour(); }} />
            </label>
            <label className={styles.field}>
              Range
              <select value={form.category_id} onChange={e => setForm({ ...form, category_id: e.target.value })}>
                {tiers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label className={styles.field}>
              Type
              <select value={form.sub_category} onChange={e => setForm({ ...form, sub_category: e.target.value })}>
                {SUB_CATEGORIES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className={`${styles.field} ${styles.check}`}>
              <input type="checkbox" checked={form.is_new} onChange={e => setForm({ ...form, is_new: e.target.checked })} />
              New launch
            </label>
            <button className={styles.primary} onClick={addFlavour} disabled={saving}>
              {saving ? 'Adding…' : '+ Add flavour'}
            </button>
          </div>
        </div>
      )}

      <div className={styles.toolbar}>
        <input className={styles.search} placeholder="Search flavour or code…" value={search} onChange={e => setSearch(e.target.value)} />
        <label className={`${styles.field} ${styles.check}`} style={{ paddingBottom: 0 }}>
          <input type="checkbox" checked={showRemoved} onChange={e => setShowRemoved(e.target.checked)} />
          Show removed
        </label>
        <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <span>
            🌡️ Planogram: <strong>◀ Left {flavours.filter(f => f.is_active && f.cabinet_side === 'left').length}</strong> ·{' '}
            <strong>▶ Right {flavours.filter(f => f.is_active && f.cabinet_side === 'right').length}</strong>
          </span>
          <button
            type="button"
            className={styles.secondary}
            style={{ padding: '0.35rem 0.65rem', fontSize: '0.8rem' }}
            onClick={() => setShowPlanogram(v => !v)}
          >
            🗺️ {showPlanogram ? 'Hide Visual Layout' : 'Visual Cabinet Layout'}
          </button>
        </span>
      </div>

      {showPlanogram && (
        <CabinetPlanogram
          supabase={supabase}
          flavours={flavours.filter(f => f.is_active)}
          onUpdated={load}
        />
      )}

      {tiers.map(tier => {
        const list = visible.filter(f => f.category_id === tier.id);
        if (!list.length) return null;
        return (
          <div key={tier.id} className={styles.card}>
            <h2 className={styles.tierTitle}>
              {tier.name} <span className={styles.count}>{list.filter(f => f.is_active).length} active</span>
            </h2>
            {list.map(f => (
              <div key={f.id} className={`${styles.row} ${f.is_active ? '' : styles.off}`}>
                <span className={styles.name}>
                  {editingId === f.id ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <input
                        className={styles.search}
                        style={{ width: 190, minWidth: 0, flex: 'none', fontWeight: 600, padding: '0.4rem 0.5rem' }}
                        autoFocus
                        value={nameEdits[f.id] ?? f.name}
                        onChange={e => setNameEdits(a => ({ ...a, [f.id]: e.target.value }))}
                        onKeyDown={e => {
                          if (e.key === 'Enter') saveName(f);
                          if (e.key === 'Escape') { setEditingId(null); }
                        }}
                      />
                      <button
                        className={styles.primary}
                        style={{ padding: '0.35rem 0.65rem', fontSize: '0.8rem' }}
                        onClick={() => saveName(f)}
                      >
                        Save
                      </button>
                      <button
                        className={styles.secondary}
                        style={{ padding: '0.35rem 0.65rem', fontSize: '0.8rem' }}
                        onClick={() => { setEditingId(null); }}
                      >
                        ✕
                      </button>
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                      <span>{f.name}</span>
                      {canEdit && (
                        <button
                          type="button"
                          className={styles.secondary}
                          style={{ padding: '0.15rem 0.45rem', fontSize: '0.75rem', lineHeight: 1 }}
                          title="Rename flavour"
                          onClick={() => {
                            setEditingId(f.id);
                            setNameEdits(a => ({ ...a, [f.id]: f.name }));
                          }}
                        >
                          ✏️ Edit
                        </button>
                      )}
                    </span>
                  )}
                  {f.is_new && <span className={styles.newTag}>New</span>}
                  {!f.is_active && <span className={styles.count}> (removed)</span>}
                </span>
                <span className={styles.meta}>{f.sub_category || '—'}</span>
                <span className={styles.meta}>{f.code || ''}</span>
                <span className={styles.meta}>
                  {canEdit ? (
                    <select
                      className={styles.search}
                      style={{ width: 128, minWidth: 0, flex: 'none', padding: '0.32rem 0.45rem', fontSize: '0.78rem' }}
                      aria-label={`${f.name} cabinet side`}
                      title="Dipping cabinet side for daily temperature spot-check"
                      value={f.cabinet_side || ''}
                      onChange={e => saveCabinetSide(f, (e.target.value || null) as 'left' | 'right' | null)}
                    >
                      <option value="">— No side</option>
                      <option value="left">◀ Left Side</option>
                      <option value="right">▶ Right Side</option>
                    </select>
                  ) : (
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                      {f.cabinet_side === 'left' ? '◀ Left' : f.cabinet_side === 'right' ? '▶ Right' : '—'}
                    </span>
                  )}
                </span>
                {canEdit ? (
                  <span className={styles.meta} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                    <input
                      className={styles.search}
                      style={{ width: 65, minWidth: 0, flex: 'none', textAlign: 'right' }}
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      placeholder="5"
                      aria-label={`${f.name} allowance percentage`}
                      title="Allowance %: standard is 5% of sales. Enter 10 for 10%, etc."
                      value={allowEdits[f.id] ?? (getFlavourAllowancePct(f) !== 5 ? String(getFlavourAllowancePct(f)) : '')}
                      onChange={e => setAllowEdits(a => ({ ...a, [f.id]: e.target.value }))}
                      onBlur={() => { if (allowEdits[f.id] !== undefined) saveAllowance(f); }}
                    />
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                      % {Number(allowEdits[f.id] ?? getFlavourAllowancePct(f)) === 5 && (allowEdits[f.id] === undefined || allowEdits[f.id] === '') ? '(default 5%)' : 'of sales'}
                    </span>
                  </span>
                ) : (
                  <span className={styles.meta}>
                    {getFlavourAllowancePct(f)}% of sales {getFlavourAllowancePct(f) === 5 ? '(default)' : ''}
                  </span>
                )}
                {canEdit ? (
                  <input className={styles.search} style={{ width: 200, minWidth: 0, flex: 'none' }} placeholder="Rista names (if different)"
                    aria-label={`${f.name} other names in Rista`} title="Other names Rista uses for this flavour, comma separated (e.g. vanilla)"
                    value={namesEdits[f.id] ?? (f.rista_names || '')}
                    onChange={e => setNamesEdits(a => ({ ...a, [f.id]: e.target.value }))}
                    onBlur={() => { if (namesEdits[f.id] !== undefined) saveRistaNames(f); }} />
                ) : f.rista_names ? <span className={styles.meta}>Rista: {f.rista_names}</span> : null}
                {canEdit && (
                  <>
                    <button className={styles.secondary} onClick={() => toggleNew(f)}>
                      {f.is_new ? 'Unmark new' : 'Mark new'}
                    </button>
                    {f.is_active
                      ? <button className={styles.danger} onClick={() => setActive(f, false)}>Remove</button>
                      : <button className={styles.secondary} onClick={() => setActive(f, true)}>Bring back</button>}
                  </>
                )}
              </div>
            ))}
          </div>
        );
      })}

      <p className={styles.subtitle}>Each row: <strong>full box (g)</strong> = grams of ice cream in one sealed bulk box · <strong>allowance (%)</strong> = scooping allowance as % of POS sales (standard default is 5%, can be set to 10% or custom; daily tallies automatically apply a 20 g base buffer for customer tastings &amp; evening door thaw) · <strong>Rista names</strong> = other names Rista uses for the flavour (e.g. &ldquo;vanilla&rdquo;). Changes save when you tap outside the box.</p>
      </>}

      {tab === 'matching' && (
        <BRSettings part="matching" canEdit={canEdit} currentTares={[]}
          flavours={flavours.filter(f => f.is_active).map(f => ({ id: f.id, name: f.name }))} />
      )}

      {toast && <div className={`${styles.toast} ${toast.ok ? styles.ok : styles.err}`}>{toast.text}</div>}
    </div>
  );
}