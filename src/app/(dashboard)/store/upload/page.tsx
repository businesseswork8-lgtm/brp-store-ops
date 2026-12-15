'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { parseRistaPOSFile, ParsedPOSReport } from '@/lib/services/rista-parser';
import {
  isDiscountReportFile,
  parseRistaDiscountReport,
  ParsedWeeklyDiscountReport,
  getDefaultTargetWeek,
  formatWeekDate,
  findMissingDiscountPosDays,
} from '@/lib/services/discount-parser';
import { parseConsumption, ParsedConsumption } from '@/lib/stock/rista-consumption';
import { isMonthEndAudit, parseMonthEndAudit, AuditLine } from '@/lib/stock/audit-files';
import { canEditStore, useActiveStore } from '@/lib/hooks/useActiveStore';
import { istDate, addDays } from '@/lib/dates';
import styles from './page.module.css';
import { isBRStore } from '@/lib/br';
import { isPancakesStore } from '@/lib/pancakes';

type Parsed = ParsedPOSReport & { fileName: string };
type Usage = ParsedConsumption & { fileName: string };
type MonthEnd = { lines: AuditLine[]; warnings: string[]; fileName: string };
type WeeklyDiscount = ParsedWeeklyDiscountReport & { fileName: string; rawFile: File };

/** Rista "Consumption Variance" = what sales used, per material. */
const isUsageFile = (name: string, text: string) =>
  /consumption\s*variance/i.test(name.replace(/_/g, ' ')) || /ideal qty/i.test(text.slice(0, 400));

const inr = (n: number) => `₹ ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const norm = (s: string | null | undefined) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function formatShortDate(ymd: string): string {
  try {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
      timeZone: 'UTC', day: 'numeric', month: 'short',
    });
  } catch {
    return ymd;
  }
}

export default function UploadPage() {
  const { supabase, store, profile, reload } = useActiveStore();

  // Only Super Admin or Admin with can_edit can pick arbitrary historical dates or delete sales
  const isEditor = canEditStore(profile, store?.id);

  // Active shift operating date in IST (honouring 6:00 AM post-midnight cutoff)
  const activeShiftDate = istDate();
  const prevShiftDate = addDays(activeShiftDate, -1);
  const todayCal = istDate(new Date());

  const [files, setFiles] = useState<Parsed[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [audit, setAudit] = useState<MonthEnd | null>(null);
  const [discountReport, setDiscountReport] = useState<WeeklyDiscount | null>(null);
  const [discountWeekPosCheck, setDiscountWeekPosCheck] = useState<{
    key: string;
    byDate: Record<string, number> | null;
  } | null>(null);

  // Target date selection state (defaults to active shift operating date)
  const [itemsDate, setItemsDate] = useState(activeShiftDate);
  const [auditDate, setAuditDate] = useState(activeShiftDate);

  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const userPickedDateRef = useRef(false);
  const prevStoreIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!store?.id) return;
    if (prevStoreIdRef.current && prevStoreIdRef.current !== store.id) {
      setFiles([]);
      setUsage(null);
      setAudit(null);
      setDiscountReport(null);
      setMessage(null);
      setItemsDate(istDate());
      setAuditDate(istDate());
      userPickedDateRef.current = false;
      if (inputRef.current) inputRef.current.value = '';
    }
    prevStoreIdRef.current = store.id;
  }, [store?.id]);

  const discountWeekKey =
    store?.id && discountReport?.isSingleMonSunWeek && discountReport.weekStart && discountReport.weekEnd
      ? `${store.id}|${discountReport.weekStart}|${discountReport.weekEnd}`
      : null;

  // Fetch POS daily discounts for the staged weekly discount report's Mon-Sun week to catch partial exports
  useEffect(() => {
    if (!discountWeekKey || !store?.id || !discountReport?.weekStart || !discountReport?.weekEnd) {
      return;
    }
    let cancelled = false;
    supabase
      .from('daily_sales_summary')
      .select('entry_date, total_discount')
      .eq('store_id', store.id)
      .gte('entry_date', discountReport.weekStart)
      .lte('entry_date', discountReport.weekEnd)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) {
          setDiscountWeekPosCheck({ key: discountWeekKey, byDate: null });
        } else {
          const map: Record<string, number> = {};
          for (const row of data as Array<{ entry_date: string; total_discount: number | null }>) {
            map[row.entry_date] = Number(row.total_discount || 0);
          }
          setDiscountWeekPosCheck({ key: discountWeekKey, byDate: map });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, discountWeekKey, store?.id, discountReport?.weekStart, discountReport?.weekEnd]);

  const discountWeekCheckLoading = Boolean(discountWeekKey && discountWeekPosCheck?.key !== discountWeekKey);
  const discountWeekPosByDate =
    discountWeekKey && discountWeekPosCheck?.key === discountWeekKey ? discountWeekPosCheck.byDate : null;

  const summary = files.find(f => f.kind === 'summary');
  const items = files.find(f => f.kind === 'items');
  const isMultiDaySummary = Boolean(summary && (summary.dailySummaries?.length || 0) > 1);

  // Effective sales date for single-day files:
  // 1. Single-day Sales Summary carries its exact internal date.
  // 2. Standalone Sales By Items / Consumption Variance uses selected itemsDate (defaults to detected filename date or activeShiftDate).
  const effectiveDate = isMultiDaySummary ? null : (summary?.date || itemsDate);

  // ---- read files ----
  const readFiles = async (list: FileList | File[]) => {
    setMessage(null);
    const newFiles: Parsed[] = [...files];
    let use: Usage | null = usage;
    let aud: MonthEnd | null = audit;
    let disc: WeeklyDiscount | null = discountReport;

    for (const file of Array.from(list).slice(0, 5)) {
      try {
        const buf = await file.arrayBuffer();
        const head = new TextDecoder().decode(buf.slice(0, 400));
        if (isMonthEndAudit(head)) {
          aud = { ...parseMonthEndAudit(buf), fileName: file.name };
        } else if (isUsageFile(file.name, head)) {
          use = { ...parseConsumption(buf, file.name), fileName: file.name };
        } else if (isDiscountReportFile(file.name, head)) {
          disc = { ...parseRistaDiscountReport(buf, file.name), fileName: file.name, rawFile: file };
        } else {
          const parsedItem = { ...parseRistaPOSFile(buf, file.name), fileName: file.name, rawFile: file };
          if (parsedItem.date && !userPickedDateRef.current) {
            setItemsDate(parsedItem.date);
          }
          const idx = newFiles.findIndex(f => f.kind === parsedItem.kind);
          if (idx >= 0) newFiles[idx] = parsedItem;
          else newFiles.push(parsedItem);
        }
      } catch (e) {
        console.error(e);
        setMessage({ type: 'error', text: `Could not read "${file.name}". Is it a Rista CSV/Excel export?` });
        return;
      }
    }
    setFiles(newFiles);
    setUsage(use);
    setAudit(aud);
    setDiscountReport(disc);
  };

  // ---- validation ----
  const problems: string[] = [];
  const notices: string[] = [];

  if (store) {
    for (const f of files) {
      problems.push(...f.warnings.map(w => `${f.fileName}: ${w}`));
      const expected = store.rista_branch_name;
      if (!expected) {
        problems.push(`The Rista branch name for ${store.name} is not set yet. Ask the Super Admin to set it.`);
      } else if (!f.branch) {
        problems.push(`"${f.fileName}" has been renamed, so we can't verify the store. Please upload the file exactly as Rista downloaded it.`);
      } else if (norm(f.branch) !== norm(expected)) {
        problems.push(`"${f.fileName}" is from "${f.branch}", but this store is ${store.name} ("${expected}"). Please download the report for this store.`);
      }
    }

    if (summary) {
      if (summary.dates.some(d => d > todayCal)) {
        problems.push('The Sales Summary includes a future date.');
      }
      if (!isEditor && summary.dates.some(d => d < prevShiftDate)) {
        problems.push('Store logins can only save Today or Yesterday. Ask an Admin or Super Admin to upload older multi-day Sales Summaries.');
      }
    }

    if (isMultiDaySummary && items) {
      problems.push(`You selected a multi-day Sales Summary (${summary!.dates.length} days) with a single-day Sales By Items file. Please save the multi-day Sales Summary first, then upload Sales By Items per day.`);
    }
    if (isMultiDaySummary && usage) {
      problems.push(`Please save the multi-day Sales Summary separately before uploading Consumption Variance.`);
    }

    if (!isMultiDaySummary && summary?.date && items?.date && summary.date !== items.date) {
      notices.push(`ℹ Sales Summary is for ${formatShortDate(summary.date)} (Sales By Items filename timestamp says ${formatShortDate(items.date)}). Both will be saved under ${formatShortDate(summary.date)}.`);
    }

    if (isMultiDaySummary && summary?.dailySummaries) {
      notices.push(`📅 Multi-day Sales Summary detected (${summary.dailySummaries.length} days: ${formatShortDate(summary.dates[0])} to ${formatShortDate(summary.dates[summary.dates.length - 1])}) — each day will be split and saved separately.`);
    }

    if (usage) {
      problems.push(...usage.warnings.map(w => `${usage.fileName}: ${w}`));
      if (store.rista_branch_name && usage.branch && norm(usage.branch) !== norm(store.rista_branch_name)) {
        problems.push(`"${usage.fileName}" is from "${usage.branch}", but this store is ${store.name}.`);
      } else if (store.rista_branch_name && !usage.branch) {
        problems.push(`"${usage.fileName}" has been renamed. Please upload it exactly as Rista downloaded it.`);
      }
    }
    if (discountReport) {
      problems.push(...discountReport.warnings.map(w => `${discountReport.fileName}: ${w}`));
      const expected = store.rista_branch_name;
      if (!expected) {
        problems.push(`The Rista branch name for ${store.name} is not set yet. Ask the Super Admin to set it.`);
      } else if (!discountReport.branch) {
        problems.push(`"${discountReport.fileName}" does not contain a Branch Name. Please export it directly from Rista.`);
      } else if (norm(discountReport.branch) !== norm(expected)) {
        problems.push(`"${discountReport.fileName}" is from "${discountReport.branch}", but this store is ${store.name} ("${expected}"). Please download the report for this store.`);
      }

      const expectedWeek = getDefaultTargetWeek(todayCal);
      if (!discountReport.minDate || !discountReport.maxDate) {
        problems.push(
          `No valid Business Dates found in "${discountReport.fileName}". Please export Rista "Discounts By Transaction" for Monday ${formatWeekDate(expectedWeek.weekStart)} to Sunday ${formatWeekDate(expectedWeek.weekEnd)}.`
        );
      } else if (!discountReport.isSingleMonSunWeek || !discountReport.weekStart || !discountReport.weekEnd) {
        problems.push(
          `Wrong date range in "${discountReport.fileName}" (${formatWeekDate(discountReport.minDate)} to ${formatWeekDate(discountReport.maxDate)}). Weekly discount breakup must be for a single Monday–Sunday week. Please export Rista "Discounts By Transaction" for ${formatWeekDate(expectedWeek.weekStart)} to ${formatWeekDate(expectedWeek.weekEnd)}.`
        );
      } else {
        if (!isEditor && discountReport.weekStart !== expectedWeek.weekStart) {
          problems.push(
            `Wrong week in "${discountReport.fileName}" (${formatWeekDate(discountReport.weekStart)} to ${formatWeekDate(discountReport.weekEnd)}). Please upload the report for ${formatWeekDate(expectedWeek.weekStart)} to ${formatWeekDate(expectedWeek.weekEnd)} (Monday to Sunday).`
          );
        }

        const missingPosDays = findMissingDiscountPosDays(discountReport, discountWeekPosByDate);

        if (missingPosDays.length > 0) {
          const missingSummary = missingPosDays
            .map(m => `${formatShortDate(m.date)} (${inr(m.posAmount)})`)
            .join(', ');
          problems.push(
            `Incomplete weekly discount file "${discountReport.fileName}" — it only covers ${discountReport.distinctDates.map(formatShortDate).join(', ')} (${discountReport.distinctDates.length}/7 days) and is missing ${missingPosDays.length} day(s) with POS discounts: ${missingSummary}. In Rista, set the Date Range to Monday ${formatWeekDate(discountReport.weekStart)} – Sunday ${formatWeekDate(discountReport.weekEnd)} before exporting.`
          );
        } else if (discountReport.distinctDates.length <= 1) {
          problems.push(
            `"${discountReport.fileName}" only contains 1 day (${formatWeekDate(discountReport.distinctDates[0])}). Weekly discount breakup must cover the full Monday–Sunday week (${formatWeekDate(discountReport.weekStart)} to ${formatWeekDate(discountReport.weekEnd)}). In Rista, change the date filter to Monday–Sunday before exporting.`
          );
        }
      }
    }
  }

  if (audit) {
    problems.push(...audit.warnings.map(w => `${audit.fileName}: ${w}`));
    if (auditDate > todayCal) problems.push('Audit date cannot be in the future.');
    if (!isEditor && auditDate < prevShiftDate) {
      problems.push('Store logins can only save counts for Today or Yesterday.');
    }
  }

  const canSave = Boolean(
    store &&
    (files.length > 0 || usage || audit || discountReport) &&
    (effectiveDate || isMultiDaySummary || audit || discountReport) &&
    !discountWeekCheckLoading &&
    problems.length === 0
  );

  // ---- save ----
  const handleSave = async () => {
    if (!store || (!effectiveDate && !isMultiDaySummary && !audit && !discountReport)) return;
    setSaving(true);
    setMessage(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Session expired. Please log in again.');

      // 0. Archive raw CSVs to Supabase Storage (best-effort, non-blocking)
      for (const f of files) {
        const rawFile = (f as { rawFile?: File }).rawFile;
        const archiveFolder = isMultiDaySummary && summary?.dates.length
          ? `${summary.dates[0]}_to_${summary.dates[summary.dates.length - 1]}`
          : effectiveDate;
        if (rawFile && archiveFolder) {
          await supabase.storage
            .from('rista-uploads')
            .upload(`${store.id}/${archiveFolder}/${f.kind}-${f.fileName}`, rawFile, { upsert: true })
            .catch(() => {});
        }
      }

      // 1. Summary: write financial columns strictly from Sales Summary (auto-split multi-day!)
      if (isMultiDaySummary && summary?.dailySummaries?.length) {
        const rowsPayload = summary.dailySummaries.map(day => {
          const s = day.summary;
          return {
            store_id: store.id,
            entry_date: day.date,
            submitted_by_profile_id: user.id,
            gross_sales: s.gross_sales, net_sales: s.net_sales, total_discount: s.total_discount,
            discount_breakdown: s.discount_breakdown,
            total_tax: s.total_tax, service_charges: s.service_charges, total_orders: s.total_orders,
            cash_amount: s.cash_amount, upi_amount: s.upi_amount, card_amount: s.card_amount,
            swiggy_amount: s.swiggy_amount, zomato_amount: s.zomato_amount, other_online_amount: s.other_online_amount,
            dine_in_amount: s.dine_in_amount, takeaway_amount: s.takeaway_amount,
            has_summary: true,
          };
        });
        const { error } = await supabase
          .from('daily_sales_summary')
          .upsert(rowsPayload, { onConflict: 'store_id,entry_date' });
        if (error) throw error;
      } else if (summary && effectiveDate) {
        const s = summary.summary;
        const { error } = await supabase.from('daily_sales_summary').upsert({
          store_id: store.id,
          entry_date: effectiveDate,
          submitted_by_profile_id: user.id,
          gross_sales: s.gross_sales, net_sales: s.net_sales, total_discount: s.total_discount,
          discount_breakdown: s.discount_breakdown,
          total_tax: s.total_tax, service_charges: s.service_charges, total_orders: s.total_orders,
          cash_amount: s.cash_amount, upi_amount: s.upi_amount, card_amount: s.card_amount,
          swiggy_amount: s.swiggy_amount, zomato_amount: s.zomato_amount, other_online_amount: s.other_online_amount,
          dine_in_amount: s.dine_in_amount, takeaway_amount: s.takeaway_amount,
          has_summary: true,
        }, { onConflict: 'store_id,entry_date' });
        if (error) throw error;
      }

      // 2. Items: save item lines solely for flavour variance tracking without modifying summary financials
      if (items && effectiveDate) {
        const { error } = await supabase.rpc('save_sales_items', {
          p_store_id: store.id,
          p_date: effectiveDate,
          p_net: items.summary.net_sales,
          p_items: items.items.map(i => ({
            sku: i.sku, item_type: i.item_type, item_name: i.item_name, variant: i.variant,
            quantity_sold: i.quantity_sold, unit_price: i.unit_price, total_price: i.total_price, category: i.category,
          })),
        });
        if (error) throw error;
      }

      // 3. Rista usage for the same day
      if (usage && effectiveDate) {
        const lines = usage.lines.map(l => ({ sku: l.sku, name: l.name, category: l.category, unit: l.unit, ideal_qty: l.ideal_qty, rate: l.rate }));
        const call = (replace: boolean) => supabase.rpc('save_rista_consumption', {
          p_store_id: store.id, p_from: effectiveDate, p_to: effectiveDate, p_file: usage.fileName, p_lines: lines, p_replace: replace,
        });
        let { error } = await call(false);
        if (error && /OVERLAP/.test(error.message)) {
          if (!confirm(`Rista usage for ${effectiveDate} is already uploaded. Replace it with this file?`)) {
            throw new Error('Not saved — usage for this day was already uploaded.');
          }
          ({ error } = await call(true));
        }
        if (error) throw error;
      }

      // 4. Month-end audit = full stock count on the audit date
      let auditNote = '';
      if (audit) {
        const { data, error } = await supabase.rpc('save_full_count', {
          p_store_id: store.id, p_date: auditDate,
          p_lines: audit.lines.map(l => ({ sku: l.sku, qty: l.qty, unit: l.unit })),
        });
        if (error) throw error;
        const r = data as { saved: number; in_file: number };
        auditNote = ` Month-end count saved (${auditDate}) for ${r.saved} tracked items (${r.in_file - r.saved} in the file aren't tracked in the app).`;
      }

      // 5. Weekly Discount Breakup (Monday-Sunday)
      if (discountReport && discountReport.weekStart && discountReport.weekEnd) {
        await supabase.storage
          .from('rista-uploads')
          .upload(
            `${store.id}/discounts-${discountReport.weekStart}_to_${discountReport.weekEnd}/${discountReport.fileName}`,
            discountReport.rawFile,
            { upsert: true }
          )
          .catch(() => {});

        const { error } = await supabase.from('weekly_discount_reports').upsert(
          {
            store_id: store.id,
            week_start: discountReport.weekStart,
            week_end: discountReport.weekEnd,
            file_name: discountReport.fileName,
            total_discount: discountReport.total_discount,
            swiggy_discount: discountReport.swiggy_discount,
            zomato_discount: discountReport.zomato_discount,
            student_discount: discountReport.student_discount,
            brand_promo_discount: discountReport.brand_promo_discount,
            voucher_loyalty_discount: discountReport.voucher_loyalty_discount,
            personal_relatives_discount: discountReport.personal_relatives_discount,
            other_discount: discountReport.other_discount,
            transaction_count: discountReport.transaction_count,
            code_breakdown: discountReport.code_breakdown,
            personal_details: discountReport.personal_details,
            student_details: discountReport.student_details,
            daily_totals: discountReport.daily_totals,
            submitted_by_profile_id: user.id,
          },
          { onConflict: 'store_id,week_start' }
        );
        if (error) throw error;
      }

      const what = [
        summary && (isMultiDaySummary ? `Sales Summary (${summary.dailySummaries?.length} days)` : 'Sales Summary'),
        items && 'Sales By Items',
        usage && 'Rista usage',
        audit && 'Month-end audit',
        discountReport && `Weekly Discounts (${discountReport.weekStart} to ${discountReport.weekEnd})`,
      ].filter(Boolean).join(' + ');

      const dateText = isMultiDaySummary && summary?.dates.length
        ? `, ${summary.dates[0]} to ${summary.dates[summary.dates.length - 1]}`
        : (files.length > 0 || usage) && effectiveDate ? `, ${effectiveDate}` : '';

      setMessage({
        type: 'success',
        text: `✅ ${what} saved for ${store.name}${dateText}.${auditNote}`,
      });
      setFiles([]);
      setUsage(null);
      setAudit(null);
      setDiscountReport(null);
      userPickedDateRef.current = false;
      if (inputRef.current) inputRef.current.value = '';
    } catch (err) {
      console.error(err);
      const msg = err instanceof Error ? err.message : (err as { message?: string })?.message || String(err);
      setMessage({
        type: 'error',
        text: /row-level security/i.test(msg)
          ? 'This day is closed for store changes. Ask your manager to upload it.'
          : 'Could not save: ' + msg,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearSalesForDate = async () => {
    if (!store || !itemsDate) return;
    if (!confirm(`Are you sure you want to remove all uploaded sales data for ${store.name} on ${itemsDate}? This will delete test dump data so you can re-upload clean files.`)) {
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase.rpc('delete_sales_data', {
        p_store_id: store.id,
        p_date: itemsDate,
      });
      if (error) throw error;
      setMessage({
        type: 'success',
        text: `🗑️ Sales data for ${itemsDate} has been completely removed. You can now upload fresh lifetime/historical files.`,
      });
    } catch (err) {
      console.error(err);
      alert('Could not clear sales data: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  if (!store) {
    return (
      <div className={styles.container}>
        No store is assigned to this login. Please contact your manager.
      </div>
    );
  }

  const s = summary?.summary;

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <div className={styles.titleArea}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>Upload Rista Files</h1>
            <span className={styles.storeBadge}>🏪 {store.name}</span>
          </div>
          {isBRStore(store) || isPancakesStore(store) ? (
            <p className={styles.subtitle}>
              At closing, download from Rista and upload:
              <br />
              <strong>1. Sales Summary</strong> &nbsp;•&nbsp; <strong>2. Sales By Items</strong> &nbsp;•&nbsp; <strong>3. Weekly Discounts By Transaction (Mon–Sun)</strong>
            </p>
          ) : (
            <p className={styles.subtitle}>
              Download from Rista and upload:
              <br />
              <strong>1. Sales Summary</strong> &nbsp;•&nbsp; <strong>2. Consumption Variance</strong> &nbsp;•&nbsp; <strong>3. Weekly Discounts By Transaction (Mon–Sun)</strong>
            </p>
          )}
        </div>
        <Link href="/store" className={styles.backLink}>
          ← Back to Store
        </Link>
      </header>

      {/* Target date selector for standalone items / usage (or Store staff Yesterday/Today shift pick) */}
      {!summary && (
        <div className={styles.dateSection}>
          <div className={styles.dateHeader}>
            <span className={styles.dateLabel}>
              {isEditor ? '👑 Admin: Target Date for Upload' : '📅 Which Shift Is This File For?'}
            </span>
            <span className={styles.dateHint}>
              {isEditor
                ? 'Select sales date for standalone Sales By Items / Consumption Variance:'
                : 'Pick Yesterday if you are uploading last night’s file after morning opening:'}
            </span>
          </div>
          <div className={styles.dateButtonGroup}>
            <button
              type="button"
              className={`${styles.dateBtn} ${itemsDate === prevShiftDate ? styles.dateBtnActive : ''}`}
              onClick={() => {
                userPickedDateRef.current = true;
                setItemsDate(prevShiftDate);
              }}
            >
              ⏮️ Yesterday ({formatShortDate(prevShiftDate)})
            </button>
            <button
              type="button"
              className={`${styles.dateBtn} ${itemsDate === activeShiftDate ? styles.dateBtnActive : ''}`}
              onClick={() => {
                userPickedDateRef.current = true;
                setItemsDate(activeShiftDate);
              }}
            >
              📅 Active Shift ({formatShortDate(activeShiftDate)})
            </button>
            {isEditor && (
              <>
                <input
                  type="date"
                  className={styles.dateInput}
                  value={itemsDate}
                  max={todayCal}
                  onChange={e => {
                    if (e.target.value) {
                      userPickedDateRef.current = true;
                      setItemsDate(e.target.value);
                    }
                  }}
                  title="Choose custom date"
                  aria-label="Target sales date"
                />
                <button
                  type="button"
                  className={styles.dateBtn}
                  style={{ marginLeft: 'auto', background: 'rgba(255, 23, 68, 0.1)', color: 'var(--danger)', borderColor: 'rgba(255, 23, 68, 0.3)' }}
                  onClick={handleClearSalesForDate}
                  title="Delete sales data for selected date"
                >
                  🗑️ Delete Sales for {formatShortDate(itemsDate)}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Audit Date selector when Month-End Audit file is staged */}
      {audit && (
        <div className={styles.dateSection}>
          <div className={styles.dateHeader}>
            <span className={styles.dateLabel}>📋 Month-End Audit Date</span>
            <span className={styles.dateHint}>Select the closing date this audit count applies to:</span>
          </div>
          <div className={styles.dateButtonGroup}>
            <input
              type="date"
              className={styles.dateInput}
              value={auditDate}
              min={!isEditor ? prevShiftDate : undefined}
              max={todayCal}
              onChange={e => e.target.value && setAuditDate(e.target.value)}
              aria-label="Audit date"
            />
          </div>
        </div>
      )}

      {/* Drop / Tap zone */}
      <div
        className={`${styles.dropZone} ${dragging ? styles.dragging : ''}`}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) readFiles(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
      >
        <input
          type="file"
          ref={inputRef}
          multiple
          accept=".csv,.xlsx,.xls"
          style={{ display: 'none' }}
          onChange={e => e.target.files && readFiles(e.target.files)}
        />
        <div className={styles.dropIcon}>📁</div>
        <h3 className={styles.dropTitle}>
          {files.length || usage || audit || discountReport
            ? [...files.map(f => f.fileName), usage?.fileName, audit?.fileName, discountReport?.fileName].filter(Boolean).join(', ')
            : 'Tap to choose file(s) from phone, or drag here'}
        </h3>
        <p className={styles.dropSubtitle}>
          {isBRStore(store) || isPancakesStore(store)
            ? 'Pick Sales Summary, Sales By Items, or Weekly Discounts By Transaction (Mon–Sun).'
            : 'Pick Sales Summary, Sales By Items, Consumption Variance, or Weekly Discounts By Transaction (Mon–Sun).'}
        </p>
      </div>

      {/* Uploaded File Cards */}
      <div className={styles.fileCardsGrid}>
        <div className={`${styles.fileCard} ${summary ? styles.fileCardReady : ''}`}>
          <div className={styles.fileCardHeader}>
            <span className={styles.fileCardTitle}>
              {summary ? '✓' : '1.'} Sales Summary
            </span>
            <span className={styles.fileCardStatusBadge}>
              {summary ? 'Ready' : 'Sales figures'}
            </span>
          </div>
          <div className={styles.fileCardMeta}>
            {summary
              ? `${summary.fileName} · Net: ₹${summary.summary.net_sales?.toLocaleString('en-IN')}`
              : 'Daily sales totals & cash/card/UPI breakdown'}
          </div>
        </div>

        <div className={`${styles.fileCard} ${items ? styles.fileCardReady : ''}`}>
          <div className={styles.fileCardHeader}>
            <span className={styles.fileCardTitle}>
              {items ? '✓' : '2.'} Sales By Items
            </span>
            <span className={styles.fileCardStatusBadge}>
              {items ? 'Ready' : 'Variance tracking'}
            </span>
          </div>
          <div className={styles.fileCardMeta}>
            {items
              ? `${items.fileName} · ${items.items?.length || 0} line(s) sold`
              : 'Flavour sales data used solely for stock variance'}
          </div>
        </div>

        {usage && (
          <div className={`${styles.fileCard} ${styles.fileCardReady}`}>
            <div className={styles.fileCardHeader}>
              <span className={styles.fileCardTitle}>✓ Consumption Variance</span>
              <span className={styles.fileCardStatusBadge}>Ready</span>
            </div>
            <div className={styles.fileCardMeta}>
              {usage.fileName} · {usage.lines.length} material lines
            </div>
          </div>
        )}

        {audit && (
          <div className={`${styles.fileCard} ${styles.fileCardReady}`}>
            <div className={styles.fileCardHeader}>
              <span className={styles.fileCardTitle}>✓ Month-End Audit</span>
              <span className={styles.fileCardStatusBadge}>Ready</span>
            </div>
            <div className={styles.fileCardMeta}>
              {audit.fileName} · {audit.lines.length} inventory count items
            </div>
          </div>
        )}

        <div className={`${styles.fileCard} ${discountReport ? styles.fileCardReady : ''}`}>
          <div className={styles.fileCardHeader}>
            <span className={styles.fileCardTitle}>
              {discountReport ? '✓' : '3.'} Weekly Discounts (Mon–Sun)
            </span>
            <span className={styles.fileCardStatusBadge}>
              {discountReport ? 'Ready' : 'Weekly breakup'}
            </span>
          </div>
          <div className={styles.fileCardMeta}>
            {discountReport
              ? `${discountReport.fileName} · ${discountReport.weekStart && discountReport.weekEnd ? `${formatShortDate(discountReport.weekStart)} – ${formatShortDate(discountReport.weekEnd)}` : 'Check dates'} · ${inr(discountReport.total_discount)}`
              : 'Rista "Discounts By Transaction" exported for Monday to Sunday'}
          </div>
        </div>
      </div>

      {(files.length > 0 || usage || audit || discountReport) && (
        <div className={styles.clearRow}>
          <button
            type="button"
            className={styles.clearBtn}
            onClick={() => {
              setFiles([]);
              setUsage(null);
              setAudit(null);
              setDiscountReport(null);
              setMessage(null);
              userPickedDateRef.current = false;
            }}
          >
            ✕ Clear selected files
          </button>
        </div>
      )}

      {/* Feedback Messages */}
      {message && (
        <div className={`${styles.alert} ${message.type === 'error' ? styles.error : styles.success}`}>
          {message.text}
        </div>
      )}

      {/* Informative Notices */}
      {notices.length > 0 && (
        <div className={`${styles.alert} ${styles.noticeAlert}`}>
          {notices.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      )}

      {/* Problems / Errors */}
      {problems.length > 0 && (
        <div className={`${styles.alert} ${styles.error}`}>
          {problems.map((p, i) => (
            <div key={i}>⚠ {p}</div>
          ))}

          {store && !store.rista_branch_name && profile?.role === 'super_admin' && (() => {
            const fromFile = files.find(f => f.branch)?.branch || usage?.branch || discountReport?.branch;
            if (!fromFile) return null;
            return (
              <button
                type="button"
                className={styles.saveButton}
                style={{ marginTop: '0.75rem' }}
                onClick={async () => {
                  if (!confirm(`Set the Rista branch name of ${store.name} to "${fromFile}"? Files from any other branch will then be refused for this store.`)) return;
                  const { error } = await supabase.from('stores').update({ rista_branch_name: fromFile }).eq('id', store.id);
                  if (error) alert('Could not save: ' + error.message);
                  else await reload();
                }}
              >
                Use &ldquo;{fromFile}&rdquo; as {store.name}&apos;s Rista branch name
              </button>
            );
          })()}
        </div>
      )}

      {/* Details & Financial Overview */}
      {(files.length > 0 || usage || audit || discountReport) && (
        <div className={styles.card}>
          <div className={styles.factRow}>
            <div className={styles.factBox}>
              <span className={styles.factLabel}>Store</span>
              <strong className={styles.factValue}>{store.name}</strong>
            </div>

            <div className={styles.factBox}>
              <span className={styles.factLabel}>Sales Date{isMultiDaySummary ? 's' : ''}</span>
              <strong className={styles.factValue}>
                {isMultiDaySummary && summary?.dates.length
                  ? `${summary.dailySummaries?.length} days (${formatShortDate(summary.dates[0])} – ${formatShortDate(summary.dates[summary.dates.length - 1])})`
                  : effectiveDate || '—'}
              </strong>
            </div>

            {items && (
              <div className={styles.factBox}>
                <span className={styles.factLabel}>Items Sold</span>
                <strong className={styles.factValue}>
                  {items.items.filter(i => i.item_type !== 'Option').length} products
                </strong>
              </div>
            )}

            {usage && (
              <div className={styles.factBox}>
                <span className={styles.factLabel}>Rista Usage</span>
                <strong className={styles.factValue}>
                  {usage.lines.filter(l => l.ideal_qty !== 0).length} materials
                </strong>
              </div>
            )}

            {audit && (
              <div className={styles.factBox}>
                <span className={styles.factLabel}>Audit Date</span>
                <strong className={styles.factValue}>{auditDate}</strong>
              </div>
            )}
          </div>

          {s && (
            <>
              <h3 className={styles.sectionTitle}>💵 Sales & Payment Breakdown</h3>
              <div className={styles.factGrid}>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Net sales</span>
                  <strong className={styles.factValue}>{inr(s.net_sales)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Orders</span>
                  <strong className={styles.factValue}>{s.total_orders}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Discounts</span>
                  <strong className={styles.factValue}>{inr(s.total_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Cash</span>
                  <strong className={styles.factValue}>{inr(s.cash_amount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>UPI</span>
                  <strong className={styles.factValue}>{inr(s.upi_amount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Card</span>
                  <strong className={styles.factValue}>{inr(s.card_amount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Swiggy</span>
                  <strong className={styles.factValue}>{inr(s.swiggy_amount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Zomato</span>
                  <strong className={styles.factValue}>{inr(s.zomato_amount)}</strong>
                </div>
                {s.other_online_amount > 0 && (
                  <div className={styles.factBox}>
                    <span className={styles.factLabel}>Other</span>
                    <strong className={styles.factValue}>{inr(s.other_online_amount)}</strong>
                  </div>
                )}
              </div>
            </>
          )}

          {discountReport && (
            <>
              <h3 className={styles.sectionTitle}>🏷️ Weekly Discount Breakup ({discountReport.weekStart && discountReport.weekEnd ? `${formatShortDate(discountReport.weekStart)} – ${formatShortDate(discountReport.weekEnd)}` : 'Invalid Date Range'})</h3>
              <div className={styles.factGrid}>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Days in File</span>
                  <strong className={styles.factValue}>{discountReport.distinctDates.length}/7 days</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Total Discount</span>
                  <strong className={styles.factValue}>{inr(discountReport.total_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Swiggy</span>
                  <strong className={styles.factValue}>{inr(discountReport.swiggy_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Zomato</span>
                  <strong className={styles.factValue}>{inr(discountReport.zomato_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Student</span>
                  <strong className={styles.factValue}>{inr(discountReport.student_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Brand Promo</span>
                  <strong className={styles.factValue}>{inr(discountReport.brand_promo_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Vouchers / Loyalty</span>
                  <strong className={styles.factValue}>{inr(discountReport.voucher_loyalty_discount)}</strong>
                </div>
                <div className={styles.factBox}>
                  <span className={styles.factLabel}>Relatives / Personal / Staff</span>
                  <strong className={styles.factValue}>{inr(discountReport.personal_relatives_discount)}</strong>
                </div>
                {discountReport.other_discount > 0 && (
                  <div className={styles.factBox}>
                    <span className={styles.factLabel}>Other</span>
                    <strong className={styles.factValue}>{inr(discountReport.other_discount)}</strong>
                  </div>
                )}
              </div>
            </>
          )}

          <div className={styles.saveSection}>
            <button
              className={styles.saveButton}
              onClick={handleSave}
              disabled={!canSave || saving}
            >
              {saving ? 'Saving to Database…' : `✓ Save to ${store.name}`}
            </button>
            {!canSave && problems.length > 0 && (
              <span className={styles.saveNotice}>
                Please resolve the issues above to enable saving.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}