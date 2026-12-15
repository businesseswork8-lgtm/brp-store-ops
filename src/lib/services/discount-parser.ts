import * as XLSX from 'xlsx';
import { addDays } from '@/lib/dates';

export type DiscountCategory =
  | 'swiggy'
  | 'zomato'
  | 'student'
  | 'brand_promo'
  | 'voucher_loyalty'
  | 'personal_relatives'
  | 'other';

export const DISCOUNT_CATEGORY_LABELS: Record<DiscountCategory, string> = {
  swiggy: 'Swiggy',
  zomato: 'Zomato',
  student: 'Student Discount',
  brand_promo: 'Brand Promo (99 / BR)',
  voucher_loyalty: 'Vouchers / Loyalty',
  personal_relatives: 'Relatives / Personal / Staff',
  other: 'Other',
};

export interface DiscountCodeBreakdownItem {
  category: DiscountCategory;
  discount_code: string;
  channel: string;
  reason: string;
  count: number;
  amount: number;
}

export interface PersonalDiscountDetail {
  date: string;
  invoice_number: string;
  discount_code: string;
  reason: string;
  remarks: string;
  customer_name: string;
  customer_phone?: string;
  applied_by: string;
  amount: number;
}

export interface DailyDiscountBucket {
  total: number;
  swiggy: number;
  zomato: number;
  student: number;
  brand_promo: number;
  voucher_loyalty: number;
  personal_relatives: number;
  other: number;
}

export interface ParsedWeeklyDiscountReport {
  branch: string | null;
  brand: string | null;
  minDate: string | null;
  maxDate: string | null;
  /** Derived Monday of minDate's week (if all rows fall in one Mon-Sun week) */
  weekStart: string | null;
  /** Derived Sunday of minDate's week (weekStart + 6) */
  weekEnd: string | null;
  /** True if all rows in the file fall within a single Mon-Sun week */
  isSingleMonSunWeek: boolean;
  distinctDates: string[];
  total_discount: number;
  swiggy_discount: number;
  zomato_discount: number;
  student_discount: number;
  brand_promo_discount: number;
  voucher_loyalty_discount: number;
  personal_relatives_discount: number;
  other_discount: number;
  transaction_count: number;
  code_breakdown: DiscountCodeBreakdownItem[];
  personal_details: PersonalDiscountDetail[];
  student_details: PersonalDiscountDetail[];
  daily_totals: Record<string, DailyDiscountBucket>;
  warnings: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Returns YYYY-MM-DD for the Monday of the week containing `ymd`. */
export function getMondayOfWeek(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  return addDays(ymd, diffToMon);
}

/** Returns YYYY-MM-DD for the Sunday of the week containing `ymd`. */
export function getSundayOfWeek(ymd: string): string {
  return addDays(getMondayOfWeek(ymd), 6);
}

/**
 * Returns the default target Monday–Sunday week for a given IST date:
 * - If today is Sunday, returns the current week ending today (Mon..Sun).
 * - Otherwise returns the most recently completed Monday..Sunday week.
 */
export function getDefaultTargetWeek(todayYmd: string): { weekStart: string; weekEnd: string } {
  const [y, m, d] = todayYmd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
  if (dow === 0) {
    const weekStart = addDays(todayYmd, -6);
    return { weekStart, weekEnd: todayYmd };
  }
  const thisMonday = getMondayOfWeek(todayYmd);
  const lastMonday = addDays(thisMonday, -7);
  return { weekStart: lastMonday, weekEnd: addDays(lastMonday, 6) };
}

/** Format YYYY-MM-DD as "Mon, 30 Nov 2026". */
export function formatWeekDate(ymd: string): string {
  try {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
      timeZone: 'UTC',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return ymd;
  }
}

/**
 * Returns dates in `posByDate` that had POS discounts (> ₹5) but are missing
 * (₹0) in the parsed weekly discount report.
 */
export function findMissingDiscountPosDays(
  report: Pick<ParsedWeeklyDiscountReport, 'daily_totals'>,
  posByDate: Record<string, number> | null | undefined
): Array<{ date: string; posAmount: number }> {
  if (!posByDate) return [];
  return Object.entries(posByDate)
    .filter(([date, posAmount]) => posAmount > 5 && (report.daily_totals[date]?.total || 0) === 0)
    .map(([date, posAmount]) => ({ date, posAmount }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Detects a Rista "Discounts By Transaction" CSV/Excel export. */
export function isDiscountReportFile(fileName: string, headText: string): boolean {
  if (/discounts?\s*by\s*transaction/i.test(fileName.replace(/_/g, ' '))) return true;
  const h = headText.toLowerCase();
  return h.includes('discount code') && h.includes('discount amount') && h.includes('business date');
}

function normalizeDate(val: unknown): string | null {
  if (val == null) return null;
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    // Excel serial date
    const utcDays = Math.floor(val - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    return dt.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  const mIso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) return `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
  const mDmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (mDmy) return `${mDmy[3]}-${mDmy[2]}-${mDmy[1]}`;
  return null;
}

function parseNum(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const n = parseFloat(String(val ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** Classify a single Rista discount row into one of the 7 business categories. */
export function classifyDiscountRow(row: {
  discountCode: string;
  channel: string;
  reason: string;
  remarks: string;
  couponProvider: string;
}): DiscountCategory {
  const code = row.discountCode.trim();
  const codeLower = code.toLowerCase();
  const chLower = row.channel.trim().toLowerCase();
  const reasonLower = row.reason.trim().toLowerCase();
  const remarksLower = row.remarks.trim().toLowerCase();
  const provLower = row.couponProvider.trim().toLowerCase();

  // 1. Delivery aggregators (channel or code)
  if (chLower.includes('swiggy') || codeLower.includes('swiggy')) return 'swiggy';
  if (chLower.includes('zomato') || codeLower.includes('zomato')) return 'zomato';

  // 2. Student discount
  if (
    codeLower.includes('student') ||
    reasonLower.includes('student') ||
    remarksLower.includes('student')
  ) {
    return 'student';
  }

  // 3. Relatives / Personal / Owner / Staff / Manual POS "Discount"
  if (
    codeLower === 'discount' ||
    codeLower.includes('owner') ||
    codeLower.includes('staff') ||
    codeLower.includes('relative') ||
    codeLower.includes('family') ||
    codeLower.includes('friend') ||
    codeLower.includes('personal') ||
    codeLower.includes('guest') ||
    reasonLower.includes('staff') ||
    reasonLower.includes('guest') ||
    reasonLower.includes('others discount') ||
    reasonLower.includes('owner') ||
    reasonLower.includes('relative') ||
    reasonLower.includes('family')
  ) {
    return 'personal_relatives';
  }

  // 4. Vouchers & Loyalty (Reelo, Xeno, voucher codes like FRC..., FHS..., FSC...)
  if (
    provLower === 'xeno' ||
    provLower === 'reelo' ||
    codeLower.includes('reelo') ||
    codeLower.includes('voucher') ||
    /^f[a-z]{2}[a-z0-9]{6,}$/i.test(code)
  ) {
    return 'voucher_loyalty';
  }

  // 5. Brand promos (99 Pancakes / Baskin Robbins campaigns)
  if (
    codeLower.includes('pancake') ||
    codeLower.includes('31%') ||
    codeLower.includes('sundae') ||
    codeLower.includes('dice') ||
    codeLower.includes('bogo') ||
    codeLower.includes('freebie') ||
    codeLower.includes('happy hour') ||
    codeLower.includes('event') ||
    codeLower.includes('merchantfunded') ||
    codeLower.includes('black friday') ||
    codeLower.includes('combo') ||
    codeLower.includes('offer') ||
    /^[0-9a-f]{24}(_\d+)?$/i.test(code)
  ) {
    return 'brand_promo';
  }

  return 'other';
}

function emptyBucket(): DailyDiscountBucket {
  return {
    total: 0,
    swiggy: 0,
    zomato: 0,
    student: 0,
    brand_promo: 0,
    voucher_loyalty: 0,
    personal_relatives: 0,
    other: 0,
  };
}

export function parseRistaDiscountReport(
  buffer: ArrayBuffer,
  fileName: string
): ParsedWeeklyDiscountReport {
  const wb = XLSX.read(buffer, { type: 'array', raw: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  const warnings: string[] = [];
  if (!rows.length) {
    return {
      branch: null,
      brand: null,
      minDate: null,
      maxDate: null,
      weekStart: null,
      weekEnd: null,
      isSingleMonSunWeek: false,
      distinctDates: [],
      total_discount: 0,
      swiggy_discount: 0,
      zomato_discount: 0,
      student_discount: 0,
      brand_promo_discount: 0,
      voucher_loyalty_discount: 0,
      personal_relatives_discount: 0,
      other_discount: 0,
      transaction_count: 0,
      code_breakdown: [],
      personal_details: [],
      student_details: [],
      daily_totals: {},
      warnings: [`"${fileName}" has no discount rows.`],
    };
  }

  // Verify required columns exist
  const firstKeys = Object.keys(rows[0]).map(k => k.trim().toLowerCase());
  if (!firstKeys.includes('discount code') || !firstKeys.includes('discount amount') || !firstKeys.includes('business date')) {
    warnings.push(`"${fileName}" is missing required Rista columns (Discount Code, Discount Amount, Business Date).`);
  }

  const branches = new Set<string>();
  const brands = new Set<string>();
  const dateSet = new Set<string>();
  const invoiceSet = new Set<string>();

  const totals = emptyBucket();
  const dailyTotals: Record<string, DailyDiscountBucket> = {};
  const codeMap = new Map<string, DiscountCodeBreakdownItem>();
  const personalByInvoice = new Map<string, PersonalDiscountDetail>();
  const studentByInvoice = new Map<string, PersonalDiscountDetail>();

  for (const r of rows) {
    const branch = String(r['Branch Name'] ?? '').trim();
    const brand = String(r['Business Brand'] ?? '').trim();
    const bDate = normalizeDate(r['Business Date']);
    const discountCode = String(r['Discount Code'] ?? '').trim();
    const amt = Math.abs(parseNum(r['Discount Amount']));
    const channel = String(r['Channel Name'] ?? '').trim();
    const reason = String(r['Reason For Discount'] ?? '').trim();
    const remarks = String(r['Remarks For Discount'] ?? '').trim();
    const appliedBy = String(r['Discount Applied By'] ?? '').trim();
    const invoiceNo = String(r['Invoice Number'] ?? '').trim();
    const couponProvider = String(r['Coupon Provider'] ?? '').trim();
    const customerName = String(r['Customer Name'] ?? '').trim();
    const customerPhone = String(r['Customer Phone'] ?? '').trim();

    if (branch) branches.add(branch);
    if (brand) brands.add(brand);
    if (bDate) dateSet.add(bDate);
    if (invoiceNo) invoiceSet.add(invoiceNo);

    if (amt === 0) continue;

    const category = classifyDiscountRow({
      discountCode,
      channel,
      reason,
      remarks,
      couponProvider,
    });

    totals.total += amt;
    totals[category] += amt;

    if (bDate) {
      if (!dailyTotals[bDate]) dailyTotals[bDate] = emptyBucket();
      dailyTotals[bDate].total += amt;
      dailyTotals[bDate][category] += amt;
    }

    const codeKey = `${category}||${discountCode}||${channel}||${reason}`;
    const existing = codeMap.get(codeKey);
    if (existing) {
      existing.count += 1;
      existing.amount += amt;
    } else {
      codeMap.set(codeKey, {
        category,
        discount_code: discountCode || '(No Code)',
        channel: channel || '-',
        reason,
        count: 1,
        amount: amt,
      });
    }

    // Aggregate personal/relatives/staff and student discounts by invoice for audit & reclassification
    if (category === 'personal_relatives' || category === 'student') {
      const targetMap = category === 'personal_relatives' ? personalByInvoice : studentByInvoice;
      const pKey = `${bDate || ''}||${invoiceNo || Math.random()}`;
      const prev = targetMap.get(pKey);
      if (prev) {
        prev.amount += amt;
      } else {
        targetMap.set(pKey, {
          date: bDate || '',
          invoice_number: invoiceNo,
          discount_code: discountCode,
          reason,
          remarks,
          customer_name: customerName,
          customer_phone: customerPhone,
          applied_by: appliedBy,
          amount: amt,
        });
      }
    }
  }

  // Fallback branch from filename if Branch Name column was blank
  let branch: string | null = branches.size > 0 ? Array.from(branches)[0] : null;
  if (!branch) {
    const fnMatch = fileName.match(/^(.+?)\s*-\s*Discounts?\s*By\s*Transaction/i);
    if (fnMatch) branch = fnMatch[1].trim();
  }
  if (branches.size > 1) {
    warnings.push(`File contains multiple branches (${Array.from(branches).join(', ')}). Export one store at a time.`);
  }

  const distinctDates = Array.from(dateSet).sort();
  const minDate = distinctDates.length > 0 ? distinctDates[0] : null;
  const maxDate = distinctDates.length > 0 ? distinctDates[distinctDates.length - 1] : null;

  let weekStart: string | null = null;
  let weekEnd: string | null = null;
  let isSingleMonSunWeek = false;

  if (minDate && maxDate) {
    const minMon = getMondayOfWeek(minDate);
    const maxMon = getMondayOfWeek(maxDate);
    if (minMon === maxMon) {
      weekStart = minMon;
      weekEnd = addDays(minMon, 6);
      isSingleMonSunWeek = true;
    }
  }

  // Round all numeric values
  for (const d of Object.keys(dailyTotals)) {
    const b = dailyTotals[d];
    b.total = round2(b.total);
    b.swiggy = round2(b.swiggy);
    b.zomato = round2(b.zomato);
    b.student = round2(b.student);
    b.brand_promo = round2(b.brand_promo);
    b.voucher_loyalty = round2(b.voucher_loyalty);
    b.personal_relatives = round2(b.personal_relatives);
    b.other = round2(b.other);
  }

  const code_breakdown = Array.from(codeMap.values())
    .map(c => ({ ...c, amount: round2(c.amount) }))
    .sort((a, b) => b.amount - a.amount);

  const personal_details = Array.from(personalByInvoice.values())
    .map(p => ({ ...p, amount: round2(p.amount) }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.amount - a.amount));

  const student_details = Array.from(studentByInvoice.values())
    .map(p => ({ ...p, amount: round2(p.amount) }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.amount - a.amount));

  return {
    branch,
    brand: brands.size > 0 ? Array.from(brands)[0] : null,
    minDate,
    maxDate,
    weekStart,
    weekEnd,
    isSingleMonSunWeek,
    distinctDates,
    total_discount: round2(totals.total),
    swiggy_discount: round2(totals.swiggy),
    zomato_discount: round2(totals.zomato),
    student_discount: round2(totals.student),
    brand_promo_discount: round2(totals.brand_promo),
    voucher_loyalty_discount: round2(totals.voucher_loyalty),
    personal_relatives_discount: round2(totals.personal_relatives),
    other_discount: round2(totals.other),
    transaction_count: invoiceSet.size,
    code_breakdown,
    personal_details,
    student_details,
    daily_totals: dailyTotals,
    warnings,
  };
}
