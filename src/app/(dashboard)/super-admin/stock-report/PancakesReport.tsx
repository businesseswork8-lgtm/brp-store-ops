'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, addDays, displayDate, shortDate } from '@/lib/dates';
import {
  PANCAKE_STATUS,
  PancakeReportRow,
  PancakeSalesLine,
  formatQty,
  signedQty,
} from '@/lib/pancakes';
import styles from '../super-admin.module.css';

export function PancakesReport() {
  const { supabase, store } = useActiveStore();
  const activeDate = istDate();
  const [from, setFrom] = useState(activeDate);
  const [to, setTo] = useState(activeDate);
  const [rows, setRows] = useState<PancakeReportRow[]>([]);
  const [salesLines, setSalesLines] = useState<PancakeSalesLine[]>([]);
  const [showSales, setShowSales] = useState(false);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!store) return;
    setLoading(true);
    setError(null);
    const [{ data: repData, error: repErr }, { data: slData }] = await Promise.all([
      supabase.rpc('pancake_period_report', { p_store_id: store.id, p_from: from, p_to: to }),
      supabase.rpc('pancake_sales_lines', { p_store_id: store.id, p_from: from, p_to: to }),
    ]);
    if (repErr) {
      setError(repErr.message);
      setRows([]);
    } else {
      setRows(((repData || []) as PancakeReportRow[]).map(r => ({
        ...r,
        opening: r.opening === null ? null : Number(r.opening),
        closing: r.closing === null ? null : Number(r.closing),
        used: r.used === null ? null : Number(r.used),
        expected_closing: r.expected_closing === null ? null : Number(r.expected_closing),
        gap: r.gap === null ? null : Number(r.gap),
        received: Number(r.received || 0),
        prep_in: Number(r.prep_in || 0),
        prep_out: Number(r.prep_out || 0),
        sold: Number(r.sold || 0),
        wasted: Number(r.wasted || 0),
        allowance: Number(r.allowance || 0),
        allowance_percent: Number(r.allowance_percent || 0),
      })));
    }
    setSalesLines((slData || []) as PancakeSalesLine[]);
    setLoading(false);
  }, [supabase, store, from, to]);

  useEffect(() => { load(); }, [load]);

  if (!store) return null;

  const overCount = rows.filter(r => r.status === 'OVER').length;
  const checkCount = rows.filter(r => r.status === 'CHECK').length;
  const okCount = rows.filter(r => r.status === 'OK').length;
  const unmatchedSales = salesLines.filter(l => l.matched_by === 'none');
  const shown = onlyIssues ? rows.filter(r => r.status === 'OVER' || r.status === 'CHECK') : rows;

  const setPreset = (daysBack: number) => {
    if (daysBack === 0) { setFrom(activeDate); setTo(activeDate); }
    else if (daysBack === 1) { const y = addDays(activeDate, -1); setFrom(y); setTo(y); }
    else { setFrom(addDays(activeDate, -(daysBack - 1))); setTo(activeDate); }
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>🥞 {store.name} — Stock Report</h1>
          <p className={styles.subtitle}>
            Period: <strong>{displayDate(from)}{from !== to ? ` → ${displayDate(to)}` : ''}</strong> · Prev Closing (Opening) + Received + Prep In − Prep Out − Rista Sales − Wastage vs Closing.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Link href="/super-admin/items" className={styles.secondaryButton} style={{ textDecoration: 'none' }}>
            ⚙️ Recipes &amp; Setup
          </Link>
          <button className={styles.primaryButton} onClick={load} disabled={loading}>
            🔄 Refresh
          </button>
        </div>
      </div>

      {/* Period Picker */}
      <div className={styles.card} style={{ marginBottom: '1rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'end', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'end' }}>
          <button className={from === activeDate && to === activeDate ? styles.primaryButton : styles.secondaryButton} onClick={() => setPreset(0)}>Today</button>
          <button className={from === addDays(activeDate, -1) && to === addDays(activeDate, -1) ? styles.primaryButton : styles.secondaryButton} onClick={() => setPreset(1)}>Yesterday</button>
          <button className={styles.secondaryButton} onClick={() => setPreset(7)}>7 Days</button>
          <button className={styles.secondaryButton} onClick={() => setPreset(15)}>15 Days</button>
          <div className={styles.fieldGroup}>
            <label>From</label>
            <input type="date" className={styles.input} value={from} max={to} onChange={e => setFrom(e.target.value)} />
          </div>
          <div className={styles.fieldGroup}>
            <label>To</label>
            <input type="date" className={styles.input} value={to} min={from} onChange={e => setTo(e.target.value)} />
          </div>
        </div>
        <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', cursor: 'pointer', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
          <input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} />
          Only Over / Check ({overCount + checkCount})
        </label>
      </div>

      {/* Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
        <div className={styles.card} style={{ margin: 0 }}>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>⚠ Over Limit</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700, color: overCount > 0 ? 'var(--danger)' : 'var(--text-primary)' }}>{overCount}</div>
        </div>
        <div className={styles.card} style={{ margin: 0 }}>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>🔍 Check Gain</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700, color: checkCount > 0 ? 'var(--warning)' : 'var(--text-primary)' }}>{checkCount}</div>
        </div>
        <div className={styles.card} style={{ margin: 0 }}>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>✓ Within Allowance</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--success)' }}>{okCount}</div>
        </div>
        <div className={styles.card} style={{ margin: 0 }}>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>🔗 Unmatched POS Items</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700, color: unmatchedSales.length > 0 ? 'var(--warning)' : 'var(--success)' }}>
            {unmatchedSales.length}
          </div>
          {unmatchedSales.length > 0 && (
            <Link href="/super-admin/items" style={{ fontSize: '0.76rem', color: 'var(--accent-primary)' }}>
              Map in Setup →
            </Link>
          )}
        </div>
      </div>

      {error && <div className={styles.card} style={{ color: 'var(--danger)', marginBottom: '1rem' }}>Error: {error}</div>}

      {/* Main Variance Table */}
      <div className={styles.card} style={{ overflowX: 'auto', marginBottom: '1rem' }}>
        {loading ? (
          <p>Loading…</p>
        ) : shown.length === 0 ? (
          <p className={styles.subtitle}>No items to display for this filter.</p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Item</th>
                <th>Opening (Prev Close)</th>
                <th>Received</th>
                <th>Prep (+/−)</th>
                <th>Closing</th>
                <th>Used</th>
                <th>Sold (Rista)</th>
                <th>Wasted</th>
                <th>Gap</th>
                <th>Allowance</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(r => {
                const st = PANCAKE_STATUS[r.status] || { label: r.status, cls: 'badgeDefault' as const, help: '' };
                return (
                  <tr key={r.item_id} style={{ background: r.status === 'OVER' ? 'rgba(255,23,68,0.06)' : undefined }}>
                    <td style={{ fontWeight: 600 }}>
                      {r.item_name}
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>{r.category_name}</div>
                    </td>
                    <td>
                      <div>{formatQty(r.opening, r.uom)}</div>
                      {r.opening_date && <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>({shortDate(r.opening_date)})</div>}
                    </td>
                    <td>{r.received ? formatQty(r.received, r.uom) : '—'}</td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: '0.82rem' }}>
                      {r.prep_in > 0 && <div style={{ color: 'var(--success)' }}>+{formatQty(r.prep_in, r.uom)}</div>}
                      {r.prep_out > 0 && <div style={{ color: 'var(--warning)' }}>−{formatQty(r.prep_out, r.uom)}</div>}
                      {!r.prep_in && !r.prep_out && '—'}
                    </td>
                    <td>
                      <div>{formatQty(r.closing, r.uom)}</div>
                      {r.closing_date && <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>({shortDate(r.closing_date)})</div>}
                    </td>
                    <td>{formatQty(r.used, r.uom)}</td>
                    <td>{r.sold ? formatQty(r.sold, r.uom) : '—'}</td>
                    <td>{r.wasted ? formatQty(r.wasted, r.uom) : '—'}</td>
                    <td style={{ fontWeight: 700, color: r.gap !== null && r.gap > r.allowance ? 'var(--danger)' : r.gap !== null && r.gap < -Math.max(r.allowance, 50) ? 'var(--warning)' : undefined }}>
                      {signedQty(r.gap, r.uom)}
                    </td>
                    <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      {formatQty(r.allowance, r.uom)} ({r.allowance_percent}%)
                    </td>
                    <td>
                      <span className={styles[st.cls]} title={st.help}>{st.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Expandable Sales Matching Breakdown */}
      <div className={styles.card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>🧾 Rista Sales By Items Breakdown ({salesLines.length} lines)</h3>
          <button className={styles.secondaryButton} onClick={() => setShowSales(s => !s)}>
            {showSales ? 'Hide' : 'Show details'}
          </button>
        </div>
        {showSales && (
          <div style={{ overflowX: 'auto', marginTop: '0.75rem' }}>
            {salesLines.length === 0 ? (
              <p className={styles.subtitle}>No Rista &ldquo;Sales By Items&rdquo; uploaded for this period.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Rista Item</th>
                    <th>Qty</th>
                    <th>Matched Recipe</th>
                    <th>Ingredients Deducted</th>
                    <th>Match</th>
                  </tr>
                </thead>
                <tbody>
                  {salesLines.map(l => (
                    <tr key={l.sales_key}>
                      <td style={{ fontWeight: 600 }}>{l.item_name}{l.variant ? ` (${l.variant})` : ''}</td>
                      <td>{l.quantity}</td>
                      <td>{l.recipe_name ? `${l.recipe_name} (${l.serving_size})` : '—'}</td>
                      <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                        {l.ingredients?.length
                          ? l.ingredients.map(ing => `${ing.item_name} ${Math.round(ing.grams * l.quantity)}g`).join(', ')
                          : '—'}
                      </td>
                      <td>
                        {l.matched_by === 'saved' && '✓ Saved'}
                        {l.matched_by === 'auto' && '⚡ Auto'}
                        {l.matched_by === 'ignored' && '🚫 Ignored'}
                        {l.matched_by === 'none' && <span style={{ color: 'var(--warning)', fontWeight: 600 }}>❓ Unmatched</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
