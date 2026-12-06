/**
 * New York Loaded Waffles recipes (with and without ice cream).
 * Used by Live Store Audit to deduct exact waffle pieces, spreads, toppings, and ice cream
 * from Rista "Sales By Items" uploads.
 */

export interface WaffleIngredient {
  itemNameMatch: string; // substring/name to match against stock items
  qtyPerUnit: number;
  unit: 'pcs' | 'g';
  isIceCream?: boolean;
}

export interface WaffleRecipe {
  id: string;
  ristaNameMatches: string[];
  ingredients: WaffleIngredient[];
}

export const WAFFLE_RECIPES: WaffleRecipe[] = [
  {
    id: 'brownie-nutella-choco-chip',
    ristaNameMatches: ['brownie', 'nutella'],
    ingredients: [
      { itemNameMatch: 'brownie waffle', qtyPerUnit: 2, unit: 'pcs' },
      { itemNameMatch: 'nutella', qtyPerUnit: 25, unit: 'g' },
      { itemNameMatch: 'dark chocolate chip', qtyPerUnit: 10, unit: 'g' },
      { itemNameMatch: 'roasted hazelnut gelato', qtyPerUnit: 40, unit: 'g', isIceCream: true },
    ],
  },
  {
    id: 'cheesecake-lotus-biscoff',
    ristaNameMatches: ['cheesecake', 'biscoff'],
    ingredients: [
      { itemNameMatch: 'cheesecake waffle', qtyPerUnit: 2, unit: 'pcs' },
      { itemNameMatch: 'biscoff spread', qtyPerUnit: 30, unit: 'g' },
      { itemNameMatch: 'biscoff crumble', qtyPerUnit: 12, unit: 'g' },
      { itemNameMatch: 'lotus biscoff', qtyPerUnit: 40, unit: 'g', isIceCream: true },
    ],
  },
  {
    id: 'chocolate-overloaded',
    ristaNameMatches: ['chocolate overloaded', 'choco overloaded'],
    ingredients: [
      { itemNameMatch: 'choco chip waffle', qtyPerUnit: 2, unit: 'pcs' },
      { itemNameMatch: 'milk choco spread', qtyPerUnit: 30, unit: 'g' },
      { itemNameMatch: 'dark chocolate chip', qtyPerUnit: 10, unit: 'g' },
      { itemNameMatch: 'bavarian chocolate', qtyPerUnit: 40, unit: 'g', isIceCream: true },
    ],
  },
  {
    id: 'blueberry-white-choco',
    ristaNameMatches: ['blueberry', 'white choco'],
    ingredients: [
      { itemNameMatch: 'plain waffle', qtyPerUnit: 2, unit: 'pcs' },
      { itemNameMatch: 'white chocolate spread', qtyPerUnit: 20, unit: 'g' },
      { itemNameMatch: 'blueberry topping', qtyPerUnit: 20, unit: 'g' },
      { itemNameMatch: 'french biscuit crumble', qtyPerUnit: 4, unit: 'g' },
      { itemNameMatch: 'blueberry cheesecake gelato', qtyPerUnit: 40, unit: 'g', isIceCream: true },
    ],
  },
];

/**
 * Returns ingredients to deduct for a sold Rista waffle item.
 * If the Rista item name or variant indicates "without ice cream", ice cream ingredients are skipped.
 */
export function matchWaffleRecipe(
  itemName: string,
  variant = ''
): WaffleIngredient[] | null {
  const combined = `${itemName} ${variant}`.toLowerCase();
  if (!combined.includes('waffle')) return null;

  const withoutIceCream =
    combined.includes('without ice') ||
    combined.includes('no ice') ||
    combined.includes('w/o ice');

  const recipe = WAFFLE_RECIPES.find(r =>
    r.ristaNameMatches.every(kw => combined.includes(kw))
  );
  if (!recipe) return null;

  return recipe.ingredients.filter(ing => !(withoutIceCream && ing.isIceCream));
}
