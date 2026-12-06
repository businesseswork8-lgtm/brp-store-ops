/**
 * 99 Pancakes: unified stock tracking matching Baskin Robbins architecture.
 * Opening + Closing weigh, Pack + Open support, Prep recipes, Menu recipes, Rista Sales Matching, and Per-item Allowance.
 */
export const PANCAKES_BRAND_ID = '11111111-1111-1111-1111-111111111111';

export const isPancakesStore = (store: { brand_id: string } | null | undefined) =>
  store?.brand_id === PANCAKES_BRAND_ID;

export type Session = 'opening' | 'closing';

export type PrepIngredient = {
  item_id: string;
  item_name: string;
  grams_per_unit: number;
};

export type PancakePrepRecipe = {
  id: string;
  brand_id: string;
  code: 'nutella_pastry' | 'nutella_cake' | 'waffle_batter' | 'pancake_batter' | string;
  name: string;
  unit_label: string;
  output_item_id: string | null;
  output_grams_per_unit: number;
  ingredients: PrepIngredient[];
};

export type MenuRecipeIngredient = {
  item_id: string | null;
  item_name: string;
  grams: number;
};

export type PancakeMenuRecipe = {
  id: string;
  brand_id: string;
  product_type: string;
  product_name: string;
  serving_size: string;
  match_words: string;
  ingredients: MenuRecipeIngredient[];
  is_active: boolean;
};

export type PancakeSalesLine = {
  sales_key: string;
  item_name: string;
  variant: string;
  item_type: string;
  category: string;
  quantity: number;
  recipe_id: string | null;
  recipe_name: string | null;
  serving_size: string | null;
  ingredients: MenuRecipeIngredient[];
  matched_by: 'saved' | 'auto' | 'ignored' | 'none';
};

export type PancakeReportRow = {
  item_id: string;
  item_name: string;
  category_name: string;
  uom: string;
  full_box_grams: number | null;
  opening: number | null;
  opening_date: string | null;
  received: number;
  prep_in: number;
  prep_out: number;
  closing: number | null;
  closing_date: string | null;
  used: number | null;
  sold: number;
  wasted: number;
  expected_closing: number | null;
  gap: number | null;
  allowance: number;
  allowance_percent: number;
  status: 'OVER' | 'CHECK' | 'OK' | 'NO_SALES' | 'NOT_COUNTED';
};

export const PANCAKE_STATUS: Record<
  PancakeReportRow['status'],
  { label: string; cls: 'badgeDanger' | 'badgeSuccess' | 'badgeDefault' | 'badgeWarning'; help: string }
> = {
  OVER: { label: '⚠ OVER LIMIT', cls: 'badgeDanger', help: 'More stock gone than sales + prep + wastage + allowance explain.' },
  CHECK: { label: '🔍 CHECK GAIN', cls: 'badgeWarning', help: 'More stock left than expected — miscount, or a delivery / prep not entered?' },
  OK: { label: '✓ OK', cls: 'badgeSuccess', help: 'Within allowance.' },
  NO_SALES: { label: '📊 Pending Sales', cls: 'badgeDefault', help: 'Sales By Items not uploaded for this period.' },
  NOT_COUNTED: { label: '⏳ Pending Weigh', cls: 'badgeDefault', help: 'Previous closing or today’s closing weigh is missing.' },
};

export function formatNetGrams(g: number | null | undefined): string {
  if (g === null || g === undefined || isNaN(Number(g))) return '—';
  const v = Math.round(Number(g));
  return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)} kg` : `${v} g`;
}

export function formatQty(q: number | null | undefined, uom = 'grams'): string {
  if (q === null || q === undefined || isNaN(Number(q))) return '—';
  const v = Math.round(Number(q));
  if (uom === 'ml') return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)} L` : `${v} ml`;
  if (uom === 'pieces') return `${v} pcs`;
  return formatNetGrams(v);
}

export function signedQty(q: number | null | undefined, uom = 'grams'): string {
  if (q === null || q === undefined || isNaN(Number(q))) return '—';
  return `${Number(q) > 0 ? '+' : ''}${formatQty(q, uom)}`;
}
