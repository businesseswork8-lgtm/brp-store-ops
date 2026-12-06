/**
 * Baskin Robbins ice cream is counted in GRAMS.
 *
 *   stock (g) = sum of tracked sealed bulk net weights (fallback 2250 g each for legacy unmarked boxes)
 *             + (open box on the scale, WITH the box − 130 g empty box)
 *
 * - FULL_BOX_GRAMS             = standard reference weight (2250 g) & fallback for untracked boxes
 * - EMPTY_BOX_GRAMS            = empty bulk box weight (130 g) — auto-deducted from machine (gross) weight
 * - BOX_TRANSFER_WASTAGE_GRAMS = 30 g wastage auto-logged when transferring leftover ice cream to a new bulk
 * - MAX_OPEN_BOX_GROSS_GRAMS   = 3800 g (supports heavy 2600 g+ bulks topped up with leftover ice cream)
 */

export const FULL_BOX_GRAMS = 2250;
export const EMPTY_BOX_GRAMS = 130;
export const BOX_TRANSFER_WASTAGE_GRAMS = 30;
export const MAX_OPEN_BOX_GROSS_GRAMS = 3800;
export const MAX_SEALED_BOX_GROSS_GRAMS = 3500;

export type BulkTubStatus = 'sealed' | 'open' | 'finished' | 'transferred_out';
export type BulkTubOpenMode = 'fresh' | 'transfer';
export type BulkTubSource = 'delivery' | 'transfer_in' | 'audit_baseline';

export type BulkTub = {
  id: string;
  store_id: string;
  item_id: string;
  purchase_order_id: string | null;
  source: BulkTubSource;
  received_date: string;
  gross_grams: number;
  tare_grams: number;
  net_grams: number;
  standard_grams: number;
  fill_variance_grams: number;
  status: BulkTubStatus;
  opened_date: string | null;
  opened_at: string | null;
  opened_mode: BulkTubOpenMode | null;
  opened_by_staff_id: string | null;
  wastage_log_id: string | null;
  finished_at: string | null;
  transferred_out_date: string | null;
  notes: string | null;
  created_at?: string;
};

export type BoxItem = { name: string; tare_grams?: number; full_box_grams?: number | null };

/** What staff type in for one flavour (strings, straight from the inputs). */
export type BoxEntry = { unopened: string; openGross: string };

export const isBoxItem = (i: { tare_grams: number }) => Number(i.tare_grams) > 0;

/** True when nothing has been typed. */
export const boxEntryEmpty = (e: BoxEntry) => e.unopened.trim() === '' && e.openGross.trim() === '';

/**
 * Parse a scale reading string into gross grams.
 * - Decimal kg like 2.73 or 1.45 always converts to grams immediately.
 * - Small integer <= 4 (e.g. 2) converts to kg only when allowIntegerKg is true.
 */
export function parseScaleGrossGrams(raw: string, allowIntegerKg = true): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const val = Number(trimmed);
  if (isNaN(val) || val < 0) return null;
  const hasDecimal = trimmed.includes('.');
  if (val > 0 && val <= 4.0 && (hasDecimal || allowIntegerKg)) {
    return Math.round(val * 1000);
  }
  return Math.round(val);
}

/**
 * Compute total net grams for `unopenedCount` sealed boxes using tracked `br_bulk_tubs`
 * when available, falling back to `fallbackBoxGrams` (2250 g) for any legacy unmarked boxes.
 */
export function computeSealedGrams(
  unopenedCount: number,
  sealedTubs?: Array<Pick<BulkTub, 'net_grams'>>,
  fallbackBoxGrams = FULL_BOX_GRAMS
): { sealedGrams: number; trackedCount: number; untrackedCount: number } {
  const n = Math.max(0, Math.floor(unopenedCount || 0));
  if (n === 0) return { sealedGrams: 0, trackedCount: 0, untrackedCount: 0 };
  const tubs = sealedTubs || [];
  if (tubs.length === 0) {
    return { sealedGrams: n * fallbackBoxGrams, trackedCount: 0, untrackedCount: n };
  }
  const usedTracked = tubs.slice(0, n);
  const trackedGrams = usedTracked.reduce((s, t) => s + Number(t.net_grams || 0), 0);
  const untrackedCount = Math.max(0, n - usedTracked.length);
  return {
    sealedGrams: Math.round(trackedGrams + untrackedCount * fallbackBoxGrams),
    trackedCount: usedTracked.length,
    untrackedCount,
  };
}

/**
 * Net grams of ice cream, or an error message staff can act on.
 * An empty entry is NOT allowed (staff enter 0 boxes if none).
 */
export function boxNet(
  item: BoxItem,
  e: BoxEntry,
  options?: {
    allowIntegerKg?: boolean;
    sealedTubs?: Array<Pick<BulkTub, 'net_grams'>>;
    sealedGramsOverride?: number | null;
  }
): { grams: number | null; grossGrams?: number; sealedGrams?: number; error: string | null } {
  if (boxEntryEmpty(e)) return { grams: null, error: null };
  const tareGrams = Number(item.tare_grams) > 0 ? Number(item.tare_grams) : EMPTY_BOX_GRAMS;
  const fullBoxGrams = Number(item.full_box_grams) > 0 ? Number(item.full_box_grams) : FULL_BOX_GRAMS;
  const maxGrossGrams = Math.max(MAX_OPEN_BOX_GROSS_GRAMS, fullBoxGrams + tareGrams + 500);

  const unopened = e.unopened.trim() === '' ? 0 : Number(e.unopened);
  const parsedGross = parseScaleGrossGrams(e.openGross, options?.allowIntegerKg ?? true);
  if (!Number.isInteger(unopened) || unopened < 0) {
    return { grams: null, error: `${item.name}: packed boxes must be a whole number` };
  }
  if (parsedGross === null) {
    return { grams: null, error: `${item.name}: check the open box weight` };
  }
  const gross = parsedGross;

  if (gross > 0 && gross < tareGrams) {
    return {
      grams: null,
      error: `${item.name}: open weight (${gross} g) is less than empty container/tray (${tareGrams} g). Enter in grams (e.g. 1450) or kg (e.g. 1.45)`,
    };
  }
  if (gross > maxGrossGrams) {
    return {
      grams: null,
      error: `${item.name}: open weight (${gross} g) exceeds maximum allowed (max ${maxGrossGrams} g)`,
    };
  }

  const openNet = gross > 0 ? gross - tareGrams : 0;
  let sealedGrams: number;
  if (options?.sealedGramsOverride !== undefined && options.sealedGramsOverride !== null) {
    sealedGrams = Math.round(Number(options.sealedGramsOverride));
  } else {
    sealedGrams = computeSealedGrams(unopened, options?.sealedTubs, fullBoxGrams).sealedGrams;
  }

  return { grams: sealedGrams + openNet, grossGrams: gross, sealedGrams, error: null };
}

/** Rebuild the inputs from a saved row. Old rows (before boxes) can't be split, so they come back blank. */
export function boxEntryFromSaved(unopened: number | null | undefined, openGross: number | null | undefined): BoxEntry {
  if (openGross === null || openGross === undefined) return { unopened: '', openGross: '' };
  return { unopened: String(unopened ?? 0), openGross: Number(openGross) > 0 ? String(openGross) : '' };
}
