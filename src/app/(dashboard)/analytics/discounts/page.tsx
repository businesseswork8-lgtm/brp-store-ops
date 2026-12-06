'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { addDays, istDate } from '@/lib/dates';
import {
  DISCOUNT_CATEGORY_LABELS,
  DiscountCategory,
  DiscountCodeBreakdownItem,
  PersonalDiscountDetail,
  formatWeekDate,
  getDefaultTargetWeek,
} from '@/lib/services/discount-parser';
import styles from '../analytics.module.css';

interface StoreRow {
  id: string;
  name: string;
  brands?: { name: string } | { name: string }[] | null;
}

interface WeeklyDiscountRow {
  id: string;
  store_id: string;
  week_start: string;
  week_end: string;
  file_name: string | null;
  total_discount: number;
  swiggy_discount: number;
  zomato_discount: number;
  student_discount: number;
  brand_promo_discount: number;
  voucher_loyalty_discount: number;
  personal_relatives_discount: number;
  other_discount: number;
  transaction_count: number;
  code_breakdown: DiscountCodeBreakdownItem[] | null;
  personal_details: PersonalDiscountDetail[] | null;
  student_details: PersonalDiscountDetail[] | null;
  updated_at: string;
}

interface DailySalesDiscountRow {
  store_id: string;
  entry_date: string;
  total_discount: number | null;
}

const inr = (n: number) =>
  `₹ ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function getBrandName(store: StoreRow): string {
  if (!store.brands) return '';
  return Array.isArray(store.brands) ? store.brands[0]?.name || '' : store.brands.name || '';
}

export default function WeeklyDiscountsPage() {
  const [supabase] = useState(() => createClient());
  const defaultWeek = useMemo(() => getDefaultTargetWeek(istDate(new Date())), []);

  const [weekStart, setWeekStart] = useState(defaultWeek.weekStart);
  const weekEnd = useMemo(() => addDays(weekStart, 6), [weekStart]);

  const [stores, setStores] = useState<StoreRow[]>([]);
  const [reports, setReports] = useState<WeeklyDiscountRow[]>([]);
  const [posSales, setPosSales] = useState<DailySalesDiscountRow[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('ALL');
  const [expandedStoreId, setExpandedStoreId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reclassifying, setReclassifying] = useState(false);

  const handleReclassify = async (
    report: WeeklyDiscountRow,
    from: 'student' | 'personal',
    index: number
  ) => {
    const srcList = [...(from === 'student' ? report.student_details || [] : report.personal_details || [])];
    const dstList = [...(from === 'student' ? report.personal_details || [] : report.student_details || [])];
    const item = srcList[index];
    if (!item) return;

    let updatedRemarks = item.remarks || '';
    if (from === 'student') {
      const note = window.prompt(
        `Move ₹${item.amount} (${item.customer_name || item.invoice_number}) from Student Discount to Relatives / Personal?\n\nOptional remark (e.g. Relative name):`,
        updatedRemarks || item.customer_name || ''
      );
      if (note === null) return;
      updatedRemarks = note.trim();
    } else {
      if (!window.confirm(`Move ₹${item.amount} (${item.customer_name || item.invoice_number}) from Relatives / Personal to Student Discount?`)) {
        return;
      }
    }

    srcList.splice(index, 1);
    dstList.unshift({ ...item, remarks: updatedRemarks });

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const newStudent = round2(
      Math.max(0, Number(report.student_discount || 0) + (from === 'student' ? -item.amount : item.amount))
    );
    const newPersonal = round2(
      Math.max(0, Number(report.personal_relatives_discount || 0) + (from === 'student' ? item.amount : -item.amount))
    );

    const payload = {
      student_discount: newStudent,
      personal_relatives_discount: newPersonal,
      student_details: from === 'student' ? srcList : dstList,
      personal_details: from === 'student' ? dstList : srcList,
    };

    setReclassifying(true);
    try {
      const { error } = await supabase
        .from('weekly_discount_reports')
        .update(payload)
        .eq('id', report.id);
      if (error) throw error;

      setReports(prev =>
        prev.map(r => (r.id === report.id ? { ...r, ...payload } : r))
      );
    } catch (err) {
      console.error(err);
      alert('Could not reclassify invoice: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setReclassifying(false);
    }
  };

  useEffect(() => {
    const loadStores = async () => {
      const { data } = await supabase
        .from('stores')
        .select('id, name, brands(name)')
        .eq('is_active', true)
        .order('name');
      if (data) setStores(data as StoreRow[]);
    };
    loadStores();
  }, [supabase]);

  useEffect(() => {
    const loadWeekData = async () => {
      setLoading(true);
      try {
        const [{ data: repData }, { data: salesData }] = await Promise.all([
          supabase
            .from('weekly_discount_reports')
            .select('*')
            .eq('week_start', weekStart),
          supabase
            .from('daily_sales_summary')
            .select('store_id, entry_date, total_discount')
            .gte('entry_date', weekStart)
            .lte('entry_date', weekEnd),
        ]);
        setReports((repData || []) as WeeklyDiscountRow[]);
        setPosSales((salesData || []) as DailySalesDiscountRow[]);
      } finally {
        setLoading(false);
      }
    };
    loadWeekData();
  }, [supabase, weekStart, weekEnd]);

  const visibleStores = useMemo(() => {
    if (selectedStoreId === 'ALL') return stores;
    return stores.filter(s => s.id === selectedStoreId);
  }, [stores, selectedStoreId]);

  const reportByStore = useMemo(() => {
    const map = new Map<string, WeeklyDiscountRow>();
    for (const r of reports) map.set(r.store_id, r);
    return map;
  }, [reports]);

  const posDiscountByStore = useMemo(() => {
    const map = new Map<string, { total: number; days: number }>();
    for (const s of posSales) {
      const prev = map.get(s.store_id) || { total: 0, days: 0 };
      prev.total += Number(s.total_discount || 0);
      prev.days += 1;
      map.set(s.store_id, prev);
    }
    return map;
  }, [posSales]);

  const totals = useMemo(() => {
    let posTotal = 0;
    let breakupTotal = 0;
    let swiggy = 0;
    let zomato = 0;
    let student = 0;
    let brandPromo = 0;
    let voucher = 0;
    let personal = 0;
    let other = 0;
    let uploadedCount = 0;

    for (const st of visibleStores) {
      posTotal += posDiscountByStore.get(st.id)?.total || 0;
      const r = reportByStore.get(st.id);
      if (r) {
        uploadedCount += 1;
        breakupTotal += Number(r.total_discount || 0);
        swiggy += Number(r.swiggy_discount || 0);
        zomato += Number(r.zomato_discount || 0);
        student += Number(r.student_discount || 0);
        brandPromo += Number(r.brand_promo_discount || 0);
        voucher += Number(r.voucher_loyalty_discount || 0);
        personal += Number(r.personal_relatives_discount || 0);
        other += Number(r.other_discount || 0);
      }
    }

    return {
      posTotal,
      breakupTotal,
      variance: breakupTotal - posTotal,
      swiggy,
      zomato,
      student,
      brandPromo,
      voucher,
      personal,
      other,
      uploadedCount,
    };
  }, [visibleStores, reportByStore, posDiscountByStore]);

  const expandedReport = expandedStoreId ? reportByStore.get(expandedStoreId) || null : null;
  const expandedStore = expandedStoreId ? stores.find(s => s.id === expandedStoreId) || null : null;

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>🏷️ Weekly Discount Reconciliation</h1>
          <p className={styles.subtitle}>
            Monday–Sunday Rista &ldquo;Discounts By Transaction&rdquo; breakup matched against Daily POS Discounts
          </p>
        </div>

        <div className={styles.controls}>
          <button
            type="button"
            className={styles.select}
            onClick={() => setWeekStart(addDays(weekStart, -7))}
            style={{ cursor: 'pointer' }}
          >
            ← Prev Week
          </button>
          <span
            style={{
              padding: '0.5rem 0.9rem',
              borderRadius: '8px',
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              fontWeight: 600,
              fontSize: '0.9rem',
            }}
          >
            {formatWeekDate(weekStart)} – {formatWeekDate(weekEnd)}
          </span>
          <button
            type="button"
            className={styles.select}
            onClick={() => setWeekStart(addDays(weekStart, 7))}
            style={{ cursor: 'pointer' }}
          >
            Next Week →
          </button>

          <select
            className={styles.select}
            value={selectedStoreId}
            onChange={e => setSelectedStoreId(e.target.value)}
          >
            <option value="ALL">All Stores ({stores.length})</option>
            {stores.map(st => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* Summary KPI Cards */}
      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statTitle}>Weekly Breakup Total</div>
          <div className={styles.statValue}>{inr(totals.breakupTotal)}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
            POS Daily Sum: <strong>{inr(totals.posTotal)}</strong> · Uploaded:{' '}
            <strong>
              {totals.uploadedCount}/{visibleStores.length}
            </strong>
          </div>
        </div>

        <div className={styles.statCard}>
          <div className={styles.statTitle}>Swiggy + Zomato</div>
          <div className={styles.statValue}>{inr(totals.swiggy + totals.zomato)}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
            Swiggy: <strong>{inr(totals.swiggy)}</strong> · Zomato: <strong>{inr(totals.zomato)}</strong>
          </div>
        </div>

        <div className={styles.statCard}>
          <div className={styles.statTitle}>Brand Promo &amp; Vouchers</div>
          <div className={styles.statValue}>{inr(totals.brandPromo + totals.voucher)}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
            Brand: <strong>{inr(totals.brandPromo)}</strong> · Loyalty/Vouchers: <strong>{inr(totals.voucher)}</strong>
          </div>
        </div>

        <div className={styles.statCard}>
          <div className={styles.statTitle}>Student + Relatives / Personal</div>
          <div className={styles.statValue} style={{ color: 'var(--warning)' }}>
            {inr(totals.student + totals.personal)}
          </div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
            Student: <strong>{inr(totals.student)}</strong> · Relatives/Staff: <strong>{inr(totals.personal)}</strong>
          </div>
        </div>
      </div>

      {/* Store-by-Store Match Table */}
      <div className={styles.card}>
        <h2 className={styles.cardTitle}>Store-wise Weekly Match (Click a store to inspect details)</h2>
        {loading ? (
          <p style={{ color: 'var(--text-secondary)' }}>Loading weekly discount reports…</p>
        ) : (
          <div className={styles.tableContainer}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Status</th>
                  <th>POS Discounts</th>
                  <th>Breakup Sheet</th>
                  <th>Diff</th>
                  <th>Swiggy</th>
                  <th>Zomato</th>
                  <th>Student</th>
                  <th>Brand Promo</th>
                  <th>Vouchers</th>
                  <th>Relatives / Personal</th>
                </tr>
              </thead>
              <tbody>
                {visibleStores.map(st => {
                  const r = reportByStore.get(st.id);
                  const pos = posDiscountByStore.get(st.id);
                  const posAmt = pos?.total || 0;
                  const diff = r ? Number(r.total_discount) - posAmt : 0;
                  const isMatched = r && Math.abs(diff) <= 5;
                  const isExpanded = expandedStoreId === st.id;

                  return (
                    <tr
                      key={st.id}
                      onClick={() => r && setExpandedStoreId(isExpanded ? null : st.id)}
                      style={{
                        cursor: r ? 'pointer' : 'default',
                        background: isExpanded ? 'rgba(99, 102, 241, 0.08)' : undefined,
                      }}
                    >
                      <td>
                        <strong>{st.name}</strong>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          {getBrandName(st)}
                        </div>
                      </td>
                      <td>
                        {r ? (
                          <span style={{ color: 'var(--success, #22c55e)', fontWeight: 600 }}>
                            ✓ Uploaded
                          </span>
                        ) : (
                          <span style={{ color: 'var(--danger, #ef4444)', fontWeight: 600 }}>
                            ⏳ Pending
                          </span>
                        )}
                      </td>
                      <td>
                        {inr(posAmt)}
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                          {pos?.days || 0}/7 days
                        </div>
                      </td>
                      <td>
                        <strong>{r ? inr(r.total_discount) : '—'}</strong>
                      </td>
                      <td>
                        {r ? (
                          <span
                            style={{
                              fontWeight: 600,
                              color: isMatched ? 'var(--success, #22c55e)' : 'var(--warning, #f59e0b)',
                            }}
                          >
                            {isMatched ? '✓ Matched' : `${diff > 0 ? '+' : ''}${inr(diff)}`}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{r ? inr(r.swiggy_discount) : '—'}</td>
                      <td>{r ? inr(r.zomato_discount) : '—'}</td>
                      <td>{r ? inr(r.student_discount) : '—'}</td>
                      <td>{r ? inr(r.brand_promo_discount) : '—'}</td>
                      <td>{r ? inr(r.voucher_loyalty_discount) : '—'}</td>
                      <td style={{ color: r && r.personal_relatives_discount > 0 ? 'var(--warning)' : undefined }}>
                        <strong>{r ? inr(r.personal_relatives_discount) : '—'}</strong>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Expanded Store Drilldown */}
      {expandedReport && expandedStore && (
        <div className={styles.card} style={{ marginTop: '1.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <div>
              <h2 className={styles.cardTitle} style={{ marginBottom: 0 }}>
                🔍 {expandedStore.name} — Detailed Breakup ({formatWeekDate(weekStart)} to {formatWeekDate(weekEnd)})
              </h2>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                File: {expandedReport.file_name || '—'} · {expandedReport.transaction_count} discounted invoices
              </div>
            </div>
            <button
              type="button"
              className={styles.select}
              onClick={() => setExpandedStoreId(null)}
              style={{ cursor: 'pointer' }}
            >
              ✕ Close
            </button>
          </div>

          {/* Relatives / Personal / Staff Audit Table */}
          <h3 style={{ fontSize: '1rem', marginBottom: '0.6rem' }}>
            👨‍👩‍👧‍👦 Relatives / Personal / Staff / Owner Discounts ({expandedReport.personal_details?.length || 0} invoices)
          </h3>
          {expandedReport.personal_details && expandedReport.personal_details.length > 0 ? (
            <div className={styles.tableContainer} style={{ marginBottom: '1.5rem' }}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Invoice #</th>
                    <th>Code</th>
                    <th>Reason</th>
                    <th>Remarks</th>
                    <th>Customer</th>
                    <th>Applied By</th>
                    <th>Amount</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {expandedReport.personal_details.map((p, idx) => (
                    <tr key={`${p.invoice_number}-${idx}`}>
                      <td>{p.date}</td>
                      <td>{p.invoice_number}</td>
                      <td>{p.discount_code}</td>
                      <td>{p.reason || '—'}</td>
                      <td><strong>{p.remarks || '—'}</strong></td>
                      <td>
                        {p.customer_name || '—'}
                        {p.customer_phone && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{p.customer_phone}</div>
                        )}
                      </td>
                      <td>{p.applied_by || '—'}</td>
                      <td style={{ color: 'var(--warning)' }}><strong>{inr(p.amount)}</strong></td>
                      <td>
                        <button
                          type="button"
                          disabled={reclassifying}
                          onClick={() => handleReclassify(expandedReport, 'personal', idx)}
                          style={{
                            padding: '0.25rem 0.5rem',
                            fontSize: '0.75rem',
                            borderRadius: '6px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-secondary)',
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          → Student
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', fontSize: '0.9rem' }}>
              No relatives, personal, or staff discounts recorded in this week.
            </p>
          )}

          {/* Student Discount Audit Table (for spotting relatives punched under Student Discount@20% in 99 Pancakes) */}
          <h3 style={{ fontSize: '1rem', marginBottom: '0.6rem' }}>
            🎓 Student Discounts ({expandedReport.student_details?.length || 0} invoices — click &ldquo;→ Relative&rdquo; if punched for a relative/known customer)
          </h3>
          {expandedReport.student_details && expandedReport.student_details.length > 0 ? (
            <div className={styles.tableContainer} style={{ marginBottom: '1.5rem' }}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Invoice #</th>
                    <th>Code</th>
                    <th>Customer</th>
                    <th>Remarks</th>
                    <th>Applied By</th>
                    <th>Amount</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {expandedReport.student_details.map((p, idx) => (
                    <tr key={`stu-${p.invoice_number}-${idx}`}>
                      <td>{p.date}</td>
                      <td>{p.invoice_number}</td>
                      <td>{p.discount_code}</td>
                      <td>
                        <strong>{p.customer_name || '—'}</strong>
                        {p.customer_phone && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{p.customer_phone}</div>
                        )}
                      </td>
                      <td>{p.remarks || '—'}</td>
                      <td>{p.applied_by || '—'}</td>
                      <td><strong>{inr(p.amount)}</strong></td>
                      <td>
                        <button
                          type="button"
                          disabled={reclassifying}
                          onClick={() => handleReclassify(expandedReport, 'student', idx)}
                          style={{
                            padding: '0.25rem 0.5rem',
                            fontSize: '0.75rem',
                            borderRadius: '6px',
                            border: '1px solid var(--warning, #f59e0b)',
                            background: 'rgba(245, 158, 11, 0.12)',
                            color: 'var(--warning, #f59e0b)',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          → Relative
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', fontSize: '0.9rem' }}>
              No student discounts recorded in this week.
            </p>
          )}

          {/* Full Code Breakdown */}
          <h3 style={{ fontSize: '1rem', marginBottom: '0.6rem' }}>
            📋 All Discount Codes ({expandedReport.code_breakdown?.length || 0})
          </h3>
          <div className={styles.tableContainer}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Discount Code</th>
                  <th>Channel</th>
                  <th>Reason</th>
                  <th>Rows</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {(expandedReport.code_breakdown || []).map((c, idx) => (
                  <tr key={`${c.discount_code}-${idx}`}>
                    <td>{DISCOUNT_CATEGORY_LABELS[c.category as DiscountCategory] || c.category}</td>
                    <td><strong>{c.discount_code}</strong></td>
                    <td>{c.channel}</td>
                    <td>{c.reason || '—'}</td>
                    <td>{c.count}</td>
                    <td><strong>{inr(c.amount)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
