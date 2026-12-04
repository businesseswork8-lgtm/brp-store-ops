/**
 * Baskin Robbins ice cream is counted in GRAMS.
 *
 *   stock (g) = packed (sealed) boxes × 2250 g
 *             + (open box on the scale, WITH the box − 130 g empty box)
 *
 * Both weights are fixed for every flavour (ice cream and gelato):
 * - FULL_BOX_GRAMS  = ice cream inside one sealed bulk box
 * - EMPTY_BOX_GRAMS = the empty bulk box itself — taken off automatically (130 g),
 *                     so staff type exactly what the scale shows.
 * - Only ONE open box per flavour is weighed. If there is no open box, leave it blank.
 */

export const FULL_BOX_GRAMS = 2250;
export const EMPTY_BOX_GRAMS = 130;
export const MAX_OPEN_BOX_GROSS_GRAMS = 2500;

export type BoxItem = { name: string; tare_grams?: number; full_box_grams?: number | null };

/** What staff type in for one flavour (strings, straight from the inputs). */
export type BoxEntry = { unopened: string; openGross: string };

export const isBoxItem = (i: { tare_grams: number }) => Number(i.tare_grams) > 0;

/** True when nothing has been typed. */
export const boxEntryEmpty = (e: BoxEntry) => e.unopened.trim() === '' && e.openGross.trim() === '';

/**
 * Net grams of ice cream, or an error message staff can act on.
 * An empty entry is NOT allowed (staff enter 0 boxes if none).
 */
export function boxNet(
  item: BoxItem,
  e: BoxEntry,
  options?: { allowIntegerKg?: boolean }
): { grams: number | null; grossGrams?: number; error: string | null } {
  if (boxEntryEmpty(e)) return { grams: null, error: null };
  const tareGrams = Number(item.tare_grams) > 0 ? Number(item.tare_grams) : EMPTY_BOX_GRAMS;
  const fullBoxGrams = Number(item.full_box_grams) > 0 ? Number(item.full_box_grams) : FULL_BOX_GRAMS;
  const maxGrossGrams = Math.max(MAX_OPEN_BOX_GROSS_GRAMS, fullBoxGrams + tareGrams + 250);

  const unopened = e.unopened.trim() === '' ? 0 : Number(e.unopened);
  let gross = e.openGross.trim() === '' ? 0 : Number(e.openGross);
  if (!Number.isInteger(unopened) || unopened < 0) return { grams: null, error: `${item.name}: packed boxes must be a whole number` };
  if (isNaN(gross) || gross < 0) return { grams: null, error: `${item.name}: check the open box weight` };

  // Smart conversion:
  // 1. Decimal kg like 1.45, 0.85 always convert to grams immediately.
  // 2. Small integer like 1 or 2 converts to kg ONLY on blur/explicit save (allowIntegerKg !== false),
  //    so typing "1" on the way to "1450" never auto-saves as 1000 g mid-keystroke.
  const allowIntKg = options?.allowIntegerKg ?? true;
  const hasDecimal = e.openGross.includes('.');
  if (gross > 0 && gross <= 3.0 && (hasDecimal || allowIntKg)) {
    gross = Math.round(gross * 1000);
  } else {
    gross = Math.round(gross);
  }

  if (gross > 0 && gross < tareGrams) {
    return { grams: null, error: `${item.name}: open weight (${gross} g) is less than empty container/tray (${tareGrams} g). Enter in grams (e.g. 1450) or kg (e.g. 1.45)` };
  }
  // Allow factory overspill capped at maxGrossGrams
  if (gross > maxGrossGrams) {
    return { grams: null, error: `${item.name}: open weight (${gross} g) exceeds maximum allowed (max ${maxGrossGrams} g)` };
  }
  const openNet = gross > 0 ? gross - tareGrams : 0;
  return { grams: unopened * fullBoxGrams + openNet, grossGrams: gross, error: null };
}

/** Rebuild the inputs from a saved row. Old rows (before boxes) can't be split, so they come back blank. */
export function boxEntryFromSaved(unopened: number | null | undefined, openGross: number | null | undefined): BoxEntry {
  if (openGross === null || openGross === undefined) return { unopened: '', openGross: '' };
  return { unopened: String(unopened ?? 0), openGross: Number(openGross) > 0 ? String(openGross) : '' };
}
