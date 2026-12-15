'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { addDays, istDate } from '@/lib/dates';
import { canEditStore, MyProfile } from '@/lib/hooks/useActiveStore';
import {
  DISCOUNT_CATEGORY_LABELS,
  DailyDiscountBucket,
  DiscountCategory,
  DiscountCodeBreakdownItem,
  PersonalDiscountDetail,
  findMissingDiscountPosDays,
  formatWeekDate,
  getDefaultTargetWeek,
  isDiscountReportFile,
  parseRistaDiscountReport,
} from '@/lib/services/discount-parser';
import styles from '../analytics.module.css';

interface StoreRow {
  id: string;
  name: string;
  rista_branch_name?: string | null;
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
  daily_totals: Record<string, DailyDiscountBucket> | null;
  updated_at: string;
}

interface DailySalesDiscountRow {
  store_id: string;
  entry_date: string;
  total_discount: number | null;
}

const inr = (n: number) =>
  `₹ ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const signedInr = (n: number) =>
  n > 0 ? `+${inr(n)}` : n < 0 ? `-${inr(Math.abs(n))}` : inr(0);

const normBranch = (s: string | null | undefined) =>
  (s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function getSheetDays(report: WeeklyDiscountRow | undefined): number {
  if (!report?.daily_totals) return 0;
  return Object.values(report.daily_totals).filter(b => Number(b?.total || 0) > 0).length;
}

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
  const [profile, setProfile] = useState<MyProfile | null>(null);
  const [reports, setReports] = useState<WeeklyDiscountRow[]>([]);
  const [posSales, setPosSales] = useState<DailySalesDiscountRow[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('ALL');
  const [expandedStoreId, setExpandedStoreId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reclassifying, setReclassifying] = useState(false);
  const [busyStoreId, setBusyStoreId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetStoreRef = useRef<StoreRow | null>(null);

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
    const loadStoresAndProfile = async () => {
      const [{ data: storeData }, { data: { user } }] = await Promise.all([
        supabase
          .from('stores')
          .select('id, name, rista_branch_name, brands(name)')
          .eq('is_active', true)
          .order('name'),
        supabase.auth.getUser(),
      ]);
      if (storeData) setStores(storeData as StoreRow[]);
      if (user) {
        const { data: prof } = await supabase
          .from('profiles')
          .select('id, role, full_name, store_access, can_edit')
          .eq('id', user.id)
          .single();
        if (prof) setProfile(prof as MyProfile);
      }
    };
    loadStoresAndProfile();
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
    const map = new Map<string, { total: number; days: number; byDate: Record<string, number> }>();
    for (const s of posSales) {
      const prev = map.get(s.store_id) || { total: 0, days: 0, byDate: {} };
      const amt = Number(s.total_discount || 0);
      prev.total += amt;
      prev.days += 1;
      prev.byDate[s.entry_date] = (prev.byDate[s.entry_date] || 0) + amt;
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
  const showActionsColumn = useMemo(
    () => visibleStores.some(st => canEditStore(profile, st.id)),
    [visibleStores, profile]
  );

  const handleDeleteReport = async (store: StoreRow, report: WeeklyDiscountRow) => {
    if (!canEditStore(profile, store.id)) return;
    const ok = window.confirm(
      `Delete uploaded weekly discount report for ${store.name} (${formatWeekDate(report.week_start)} – ${formatWeekDate(report.week_end)})?\n\nFile: ${report.file_name || 'Unknown'} (${inr(report.total_discount)})\n\nYou can re-upload the corrected Monday–Sunday sheet right after deleting.`
    );
    if (!ok) return;

    setBusyStoreId(store.id);
    setStatusMessage(null);
    try {
      const { error } = await supabase
        .from('weekly_discount_reports')
        .delete()
        .eq('id', report.id);
      if (error) throw error;

      if (report.file_name) {
        await supabase.storage
          .from('rista-uploads')
          .remove([`${report.store_id}/discounts-${report.week_start}_to_${report.week_end}/${report.file_name}`])
          .catch(() => {});
      }

      setReports(prev => prev.filter(r => r.id !== report.id));
      if (expandedStoreId === store.id) setExpandedStoreId(null);
      setStatusMessage({
        type: 'success',
        text: `🗑️ Deleted weekly discount sheet for ${store.name} (${formatWeekDate(report.week_start)} – ${formatWeekDate(report.week_end)}).`,
      });
    } catch (err) {
      console.error(err);
      setStatusMessage({
        type: 'error',
        text: 'Could not delete report: ' + (err instanceof Error ? err.message : String(err)),
      });
    } finally {
      setBusyStoreId(null);
    }
  };

  const triggerStoreUpload = (store: StoreRow) => {
    if (!canEditStore(profile, store.id)) return;
    uploadTargetStoreRef.current = store;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleUploadFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetStore = uploadTargetStoreRef.current;
    e.target.value = '';
    if (!file || !targetStore) return;

    setBusyStoreId(targetStore.id);
    setStatusMessage(null);
    try {
      const buf = await file.arrayBuffer();
      const head = new TextDecoder().decode(buf.slice(0, 400));
      if (!isDiscountReportFile(file.name, head)) {
        throw new Error(`"${file.name}" does not look like a Rista "Discounts By Transaction" export.`);
      }

      const parsed = parseRistaDiscountReport(buf, file.name);
      if (parsed.warnings.length > 0) {
        throw new Error(parsed.warnings[0]);
      }

      const expectedBranch = targetStore.rista_branch_name;
      if (expectedBranch && !parsed.branch) {
        throw new Error(
          `"${file.name}" does not contain a Branch Name. Please export it directly from Rista.`
        );
      }
      if (expectedBranch && parsed.branch && normBranch(parsed.branch) !== normBranch(expectedBranch)) {
        throw new Error(
          `"${file.name}" belongs to "${parsed.branch}", not ${targetStore.name} ("${expectedBranch}").`
        );
      }

      if (!parsed.minDate || !parsed.maxDate || !parsed.isSingleMonSunWeek || !parsed.weekStart || !parsed.weekEnd) {
        throw new Error(
          `"${file.name}" must contain dates from a single Monday–Sunday week (${formatWeekDate(weekStart)} – ${formatWeekDate(weekEnd)}). Found: ${parsed.minDate || 'none'} to ${parsed.maxDate || 'none'}.`
        );
      }

      if (parsed.weekStart !== weekStart) {
        throw new Error(
          `"${file.name}" is for week ${formatWeekDate(parsed.weekStart)} – ${formatWeekDate(parsed.weekEnd)}, but you are currently viewing ${formatWeekDate(weekStart)} – ${formatWeekDate(weekEnd)}. Switch to that week first or export the correct week.`
        );
      }

      const posByDate = posDiscountByStore.get(targetStore.id)?.byDate;
      const missingPosDays = findMissingDiscountPosDays(parsed, posByDate);
      if (missingPosDays.length > 0) {
        const missingList = missingPosDays
          .map(m => `${formatWeekDate(m.date)} (${inr(m.posAmount)})`)
          .join(', ');
        throw new Error(
          `Incomplete file "${file.name}" — it only covers ${parsed.distinctDates.length}/7 days and is missing POS discount days: ${missingList}. Re-export from Rista with Date Range set to ${formatWeekDate(weekStart)} – ${formatWeekDate(weekEnd)}.`
        );
      }

      if (parsed.distinctDates.length <= 1) {
        throw new Error(
          `"${file.name}" only contains 1 day (${formatWeekDate(parsed.distinctDates[0])}). Please export the full Monday–Sunday week from Rista.`
        );
      }

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      await supabase.storage
        .from('rista-uploads')
        .upload(
          `${targetStore.id}/discounts-${parsed.weekStart}_to_${parsed.weekEnd}/${file.name}`,
          file,
          { upsert: true }
        )
        .catch(() => {});

      const { data: savedRow, error } = await supabase
        .from('weekly_discount_reports')
        .upsert(
          {
            store_id: targetStore.id,
            week_start: parsed.weekStart,
            week_end: parsed.weekEnd,
            file_name: file.name,
            total_discount: parsed.total_discount,
            swiggy_discount: parsed.swiggy_discount,
            zomato_discount: parsed.zomato_discount,
            student_discount: parsed.student_discount,
            brand_promo_discount: parsed.brand_promo_discount,
            voucher_loyalty_discount: parsed.voucher_loyalty_discount,
            personal_relatives_discount: parsed.personal_relatives_discount,
            other_discount: parsed.other_discount,
            transaction_count: parsed.transaction_count,
            code_breakdown: parsed.code_breakdown,
            personal_details: parsed.personal_details,
            student_details: parsed.student_details,
            daily_totals: parsed.daily_totals,
            submitted_by_profile_id: user.id,
          },
          { onConflict: 'store_id,week_start' }
        )
        .select('*')
        .single();

      if (error) throw error;

      if (savedRow) {
        setReports(prev => {
          const rest = prev.filter(r => r.store_id !== targetStore.id);
          return [...rest, savedRow as WeeklyDiscountRow];
        });
      }
      setExpandedStoreId(targetStore.id);
      setStatusMessage({
        type: 'success',
        text: `✅ Uploaded ${file.name} for ${targetStore.name} (${parsed.distinctDates.length}/7 days · ${inr(parsed.total_discount)}).`,
      });
    } catch (err) {
      console.error(err);
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyStoreId(null);
    }
  };

  return (
    <div className={styles.container}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.xlsx,.xls"
        style={{ display: 'none' }}
        onChange={handleUploadFileSelected}
      />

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

      {/* Status Banner for Delete / Re-upload */}
      {statusMessage && (
        <div
          style={{
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            marginBottom: '1rem',
            fontWeight: 500,
            fontSize: '0.9rem',
            border: `1px solid ${statusMessage.type === 'error' ? 'rgba(239, 68, 68, 0.4)' : 'rgba(34, 197, 94, 0.4)'}`,
            background: statusMessage.type === 'error' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(34, 197, 94, 0.12)',
            color: statusMessage.type === 'error' ? '#fca5a5' : '#86efac',
          }}
        >
          {statusMessage.text}
        </div>
      )}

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
                  {showActionsColumn && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visibleStores.map(st => {
                  const r = reportByStore.get(st.id);
                  const pos = posDiscountByStore.get(st.id);
                  const posAmt = pos?.total || 0;
                  const sheetDays = getSheetDays(r);
                  const posDays = pos?.days || 0;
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
                        {r && (
                          <div
                            style={{
                              fontSize: '0.72rem',
                              color: sheetDays < posDays ? 'var(--warning, #f59e0b)' : 'var(--text-secondary)',
                            }}
                          >
                            {sheetDays}/7 days
                          </div>
                        )}
                      </td>
                      <td>
                        {r ? (
                          <div>
                            <span
                              style={{
                                fontWeight: 600,
                                color: isMatched ? 'var(--success, #22c55e)' : 'var(--warning, #f59e0b)',
                              }}
                            >
                              {isMatched ? '✓ Matched' : signedInr(diff)}
                            </span>
                            {!isMatched && sheetDays < posDays && (
                              <div style={{ fontSize: '0.72rem', color: 'var(--warning, #f59e0b)' }}>
                                Only {sheetDays}/{posDays} POS days in sheet
                              </div>
                            )}
                          </div>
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
                      {showActionsColumn && (
                        <td onClick={ev => ev.stopPropagation()} style={{ whiteSpace: 'nowrap' }}>
                          {canEditStore(profile, st.id) ? (
                            <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                              <button
                                type="button"
                                disabled={busyStoreId === st.id}
                                onClick={() => triggerStoreUpload(st)}
                                style={{
                                  padding: '0.28rem 0.55rem',
                                  fontSize: '0.75rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-color)',
                                  background: 'var(--bg-secondary)',
                                  color: 'var(--text-primary)',
                                  cursor: busyStoreId === st.id ? 'wait' : 'pointer',
                                }}
                                title={r ? 'Replace weekly discount sheet' : 'Upload weekly discount sheet'}
                              >
                                {busyStoreId === st.id ? 'Saving…' : r ? '🔄 Re-upload' : '📤 Upload'}
                              </button>
                              {r && (
                                <button
                                  type="button"
                                  disabled={busyStoreId === st.id}
                                  onClick={() => handleDeleteReport(st, r)}
                                  style={{
                                    padding: '0.28rem 0.5rem',
                                    fontSize: '0.75rem',
                                    borderRadius: '6px',
                                    border: '1px solid rgba(239, 68, 68, 0.35)',
                                    background: 'rgba(239, 68, 68, 0.1)',
                                    color: '#f87171',
                                    cursor: busyStoreId === st.id ? 'wait' : 'pointer',
                                  }}
                                  title="Delete uploaded weekly discount report"
                                >
                                  🗑️ Delete
                                </button>
                              )}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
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
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              {canEditStore(profile, expandedStore.id) && (
                <>
                  <button
                    type="button"
                    disabled={busyStoreId === expandedStore.id}
                    className={styles.select}
                    onClick={() => triggerStoreUpload(expandedStore)}
                    style={{ cursor: 'pointer' }}
                  >
                    {busyStoreId === expandedStore.id ? 'Saving…' : '🔄 Re-upload Sheet'}
                  </button>
                  <button
                    type="button"
                    disabled={busyStoreId === expandedStore.id}
                    className={styles.select}
                    onClick={() => handleDeleteReport(expandedStore, expandedReport)}
                    style={{
                      cursor: 'pointer',
                      borderColor: 'rgba(239, 68, 68, 0.4)',
                      color: '#f87171',
                    }}
                  >
                    🗑️ Delete Sheet
                  </button>
                </>
              )}
              <button
                type="button"
                className={styles.select}
                onClick={() => setExpandedStoreId(null)}
                style={{ cursor: 'pointer' }}
              >
                ✕ Close
              </button>
            </div>
          </div>

          {/* Day-by-Day Reconciliation (Mon-Sun) */}
          <h3 style={{ fontSize: '1rem', marginBottom: '0.6rem' }}>
            📅 Day-by-Day Reconciliation ({getSheetDays(expandedReport)}/7 days in uploaded sheet)
          </h3>
          <div className={styles.tableContainer} style={{ marginBottom: '1.5rem' }}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>POS Discounts</th>
                  <th>Uploaded Sheet</th>
                  <th>Diff</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map(d => {
                  const posDay = posDiscountByStore.get(expandedStore.id)?.byDate[d] || 0;
                  const sheetDay = Number(expandedReport.daily_totals?.[d]?.total || 0);
                  const dayDiff = sheetDay - posDay;
                  const dayMatched = Math.abs(dayDiff) <= 5;
                  const missingInSheet = posDay > 5 && sheetDay === 0;
                  const missingInPos = sheetDay > 5 && posDay === 0;

                  return (
                    <tr key={d}>
                      <td>{formatWeekDate(d)}</td>
                      <td>{inr(posDay)}</td>
                      <td><strong>{inr(sheetDay)}</strong></td>
                      <td
                        style={{
                          fontWeight: 600,
                          color: dayMatched ? 'var(--success, #22c55e)' : 'var(--warning, #f59e0b)',
                        }}
                      >
                        {dayMatched ? '✓ Matched' : signedInr(dayDiff)}
                      </td>
                      <td style={{ fontSize: '0.82rem' }}>
                        {dayMatched ? (
                          <span style={{ color: 'var(--success, #22c55e)' }}>✓ OK</span>
                        ) : missingInSheet ? (
                          <span style={{ color: 'var(--danger, #ef4444)', fontWeight: 600 }}>
                            ⚠ Missing in uploaded sheet
                          </span>
                        ) : missingInPos ? (
                          <span style={{ color: 'var(--text-secondary)' }}>
                            POS summary not uploaded
                          </span>
                        ) : (
                          <span style={{ color: 'var(--warning, #f59e0b)' }}>
                            ⚠ Amount mismatch
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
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
