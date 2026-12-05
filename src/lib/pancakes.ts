/**
 * 99 Pancakes: daily net-weight stock tracking + Nutella Cake & Batter Prep logs.
 */
export const PANCAKES_BRAND_ID = '11111111-1111-1111-1111-111111111111';

export const isPancakesStore = (store: { brand_id: string } | null | undefined) =>
  store?.brand_id === PANCAKES_BRAND_ID;

export type PrepIngredient = {
  item_id: string;
  item_name: string;
  grams_per_unit: number;
};

export type PancakePrepRecipe = {
  id: string;
  brand_id: string;
  code: 'nutella_cake' | 'waffle_batter' | 'pancake_batter' | string;
  name: string;
  unit_label: string;
  output_item_id: string | null;
  output_grams_per_unit: number;
  ingredients: PrepIngredient[];
};

export type DailyPrepLog = {
  id: string;
  store_id: string;
  recipe_code: string;
  entry_date: string;
  quantity: number;
  staff_member_id: string | null;
};

export function formatNetGrams(g: number | null | undefined): string {
  if (g === null || g === undefined || isNaN(Number(g))) return '—';
  const v = Math.round(Number(g));
  return Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)} kg` : `${v} g`;
}
