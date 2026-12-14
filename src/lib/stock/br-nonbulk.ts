import { matchWaffleRecipe } from '@/lib/stock/waffle-recipes';

export type NonBulkStockItem = {
  id: string;
  store_id: string;
  category_group: string;
  sub_category: string;
  item_name: string;
  flavour: string;
  unit: string;
  pack_size: number;
  quantity: number;
  baseline_date: string;
  tjuk_price: number;
  include_in_value: boolean;
  notes: string | null;
  sort_order: number;
  updated_at: string;
};

export type NonBulkMovement = {
  id: string;
  store_id: string;
  nonbulk_item_id: string;
  entry_date: string;
  movement: 'received' | 'transfer_in' | 'transfer_out' | 'wastage';
  quantity: number;
  po_reference: string | null;
  staff_member_id: string | null;
  created_at: string;
  staff_members?: { name: string } | null;
};

export type RistaSaleRow = {
  entry_date: string;
  item_name: string;
  variant?: string | null;
  category?: string | null;
  quantity_sold: number;
};

export type NonBulkLiveRow = NonBulkStockItem & {
  inward_qty: number;
  outward_qty: number;
  sold_qty: number;
  live_qty: number;
  live_value: number;
};

export const STOCK_CATEGORY_ORDER = [
  'Ice Cream Bulk',
  'Prepack',
  'Cakes',
  'Bakery & Waffles',
  'Syrups & Spreads',
  'Sticks & Bars',
] as const;

export const STOCK_CATEGORY_META: Record<string, { icon: string; color: string }> = {
  'Ice Cream Bulk': { icon: '🍨', color: '#6366f1' },
  'Prepack': { icon: '🥡', color: '#06b6d4' },
  'Cakes': { icon: '🎂', color: '#ec4899' },
  'Bakery & Waffles': { icon: '🧇', color: '#f59e0b' },
  'Syrups & Spreads': { icon: '🍫', color: '#a855f7' },
  'Sticks & Bars': { icon: '🍡', color: '#10b981' },
};

export function computeNonBulkValue(
  qty: number,
  packSize: number,
  tjukPrice: number,
  includeInValue = true
): number {
  if (!includeInValue) return 0;
  const q = Number(qty) || 0;
  const pack = Number(packSize) > 0 ? Number(packSize) : 1;
  const price = Number(tjukPrice) || 0;
  if (q <= 0 || price <= 0) return 0;
  return (q / pack) * price;
}

/** Normalize Rista POS strings and fix known Baskin Robbins POS typos. */
function normRista(s: string | null | undefined): string {
  return (s || '')
    .toLowerCase()
    .replace(/['’`]/g, ' ')
    .replace(/[^a-z0-9@]+/g, ' ')
    .replace(/\balphaso\b|\balfanso\b|\balf\b/g, 'alphonso')
    .replace(/\bmississpie\b|\bmissisipi\b|\bmissisippi\b|\bmississipi\b/g, 'mississippi')
    .replace(/\bvanila\b/g, 'vanilla')
    .replace(/\bfantacy\b/g, 'fantasy')
    .replace(/\bhazlenut\b/g, 'hazelnut')
    .replace(/\bkit\s*kat\b/g, 'kitkat')
    .replace(/\bblue\s+berry\b/g, 'blueberry')
    .replace(/\bcheese\s+cake\b/g, 'cheesecake')
    .replace(/\blava\s*cake\b/g, 'lava cake')
    .replace(/\bblack\s+current\b/g, 'black currant')
    .replace(/\bhop\s+scotch\b/g, 'hopscotch')
    .replace(/\bv\s*b\s*strawberry\b/g, 'very berry strawberry')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Canonical flavour key extracted from a Rista line or NonBulkStockItem. */
function detectFlavourKey(text: string): string | null {
  const checks: Array<[string, string[]]> = [
    ['very berry strawberry', ['very berry strawberry', 'strawberry']],
    ['butterscotch ribbon', ['butterscotch ribbon']],
    ['hopscotch butterscotch', ['hopscotch']],
    ['bavarian chocolate', ['bavarian chocolate', 'bavarian']],
    ['mississippi mud', ['mississippi mud']],
    ['honey nut crunch', ['honey nut']],
    ['cotton candy', ['cotton candy']],
    ['alphonso mango', ['alphonso mango', 'mango']],
    ['dutch choco kitkat', ['kitkat']],
    ['dutch chocolate', ['dutch chocolate', 'dutch choco']],
    ['classic vanilla', ['classic vanilla', 'vanilla']],
    ['belgian bliss', ['belgian bliss']],
    ['cookies n cream', ['cookies n cream', 'cookies and cream', 'oreo']],
    ['gold medal ribbon', ['gold medal']],
    ['three cheers chocolate', ['three cheers']],
    ['black currant', ['black currant']],
    ['hazelnut gelato', ['hazelnut gelato', 'roasted hazelnut']],
    ['hazelnut rocher', ['hazelnut rocher', 'hazelnut']],
    ['fruit overload', ['fruit overload']],
    ['black forest', ['black forest']],
    ['chocolate truffle', ['chocolate truffle']],
    ['pineapple', ['pineapple']],
    ['pistachio caramel', ['pistachio caramel', 'pistachio']],
    ['red velvet fantasy', ['red velvet']],
    ['lotus biscoff', ['biscoff']],
    ['blueberry', ['blueberry']],
    ['dubai chocolate', ['dubai chocolate', 'dubai']],
  ];
  for (const [key, patterns] of checks) {
    if (patterns.some(p => text.includes(p))) return key;
  }
  return null;
}

/**
 * Maps a single Rista "Sales By Items" row to non-bulk stock deductions.
 * Excludes hand-scooped tubs, scoops, and roll cakes (which are weighed daily in br_flavour_counts).
 */
export function matchRistaLineToNonBulk(
  sale: RistaSaleRow,
  items: NonBulkStockItem[]
): Array<{ itemId: string; deductQty: number }> {
  const qty = Number(sale.quantity_sold) || 0;
  if (qty <= 0) return [];

  const rawCombined = `${sale.item_name || ''} ${sale.variant || ''}`.trim();
  const text = normRista(`${sale.item_name || ''} ${sale.variant || ''} ${sale.category || ''}`);
  const itemText = normRista(rawCombined);

  // Skip roll cakes (weighed daily in br_flavour_counts)
  if (itemText.includes('roll cake') || itemText.includes('roll ice cream') || itemText.includes('iranian pista')) {
    return [];
  }

  // 1. New York Loaded Waffles (multi-ingredient recipes)
  const waffleIngs = matchWaffleRecipe(sale.item_name || '', sale.variant || '');
  if (waffleIngs) {
    const out: Array<{ itemId: string; deductQty: number }> = [];
    for (const ing of waffleIngs) {
      if (ing.isIceCream) continue; // ice cream bulk is weighed daily
      const needle = ing.itemNameMatch.toLowerCase();
      const matched = items.find(i =>
        `${i.item_name} ${i.flavour}`.toLowerCase().includes(needle)
      );
      if (matched) {
        out.push({ itemId: matched.id, deductQty: ing.qtyPerUnit * qty });
      }
    }
    return out;
  }

  // Helper to find item by sub_category + flavour key
  const findBySubAndFlavour = (subCat: string, flavKey: string | null) => {
    if (!flavKey) return undefined;
    const pool = items.filter(i => i.sub_category.toLowerCase() === subCat.toLowerCase());
    return pool.find(i => {
      const f = normRista(`${i.item_name} ${i.flavour}`);
      return detectFlavourKey(f) === flavKey || f.includes(flavKey);
    });
  };

  // 2. Skip hand-scooped / freshly scooped / value pack / 500ml family pack / 1L party pack (scooped from bulk)
  const isHandScooped =
    text.includes('hand scooped') ||
    text.includes('freshly scooped') ||
    text.includes('value pack') ||
    text.includes('500 ml family pack') ||
    text.includes('500ml family pack') ||
    text.includes('1 litre party pack') ||
    text.includes('1000 ml') ||
    text.includes('1000ml') ||
    text.includes('small scoop') ||
    text.includes('regular scoop') ||
    text.includes('double scoop');

  if (!isHandScooped) {
    const flavKey = detectFlavourKey(itemText);

    // 2a. Prepack 700ml Tubs (factory sealed / prepack / prp / @ price tag)
    const is700 = itemText.includes('700 ml') || itemText.includes('700ml');
    const isPrepackSignal =
      text.includes('factory sealed') ||
      text.includes('prepack') ||
      text.includes('prp') ||
      text.includes('home packs') ||
      itemText.includes('@');
    if (is700 && isPrepackSignal) {
      const m = findBySubAndFlavour('700ml Tub', flavKey);
      if (m) return [{ itemId: m.id, deductQty: qty }];
    }

    // 2b. Prepack 450ml Tubs
    const is450 = itemText.includes('450 ml') || itemText.includes('450ml');
    if (is450) {
      const m = findBySubAndFlavour('450ml Tub', flavKey);
      if (m) return [{ itemId: m.id, deductQty: qty }];
    }

    // 2c. Rocks 192ml
    if (itemText.includes('rocks') || itemText.includes('192 ml') || itemText.includes('192ml')) {
      const m = findBySubAndFlavour('Rocks 192ml', flavKey);
      if (m) return [{ itemId: m.id, deductQty: qty }];
    }

    // 2d. Prepack 175ml Sundae Cups
    if (
      itemText.includes('sundae cup') ||
      itemText.includes('sundae pp') ||
      itemText.includes('175 ml') ||
      itemText.includes('175ml') ||
      text.includes('prepack sundae')
    ) {
      const m = findBySubAndFlavour('Prepack 175ml Sundae', flavKey);
      if (m) return [{ itemId: m.id, deductQty: qty }];
    }

    // 2e. No Added Sugar (NAS) 100ml Cups
    if (
      (itemText.includes('100 ml') || itemText.includes('100ml')) &&
      (itemText.includes('nas') || itemText.includes('no added sugar') || itemText.includes('mf 100ml') || text.includes('impulse'))
    ) {
      const m = findBySubAndFlavour('No Added Sugar 100ml', flavKey);
      if (m) return [{ itemId: m.id, deductQty: qty }];
    }
  }

  // 3. 500gm & 350gm Ice Cream Cakes
  if (
    itemText.includes('cake') &&
    !itemText.includes('lava cake') &&
    !itemText.includes('pancake') &&
    (itemText.includes('500 g') || itemText.includes('500g') || itemText.includes('500 gm') || itemText.includes('500gm') || text.includes('ice cream cakes'))
  ) {
    const flavKey = detectFlavourKey(itemText);
    const m = findBySubAndFlavour('500gm Cake', flavKey);
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }

  if (
    itemText.includes('cake') &&
    (itemText.includes('350 g') || itemText.includes('350g') || itemText.includes('350 gm') || itemText.includes('350gm'))
  ) {
    const flavKey = detectFlavourKey(itemText);
    const m = findBySubAndFlavour('350gm Cake', flavKey);
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }

  // 4. Sticks & Bars (note: "(2 Sticks Bar)" deducts 2 pcs per unit sold)
  if (
    itemText.includes('stick') ||
    itemText.includes('doublet bar') ||
    itemText.includes('65 ml') ||
    itemText.includes('65ml') ||
    itemText.includes('65 gm') ||
    itemText.includes('65gm') ||
    (itemText.includes('bar') && (text.includes('impulse') || itemText.includes('@')))
  ) {
    const mult = itemText.includes('2 sticks') ? 2 : 1;
    const sticks = items.filter(i => i.sub_category === 'Sticks & Bars');
    let matched: NonBulkStockItem | undefined;
    if (itemText.includes('almond') && itemText.includes('caramel')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('almond'));
    } else if (itemText.includes('doublet') || itemText.includes('double choco') || itemText.includes('choco fudge')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('double choco'));
    } else if (itemText.includes('vanilla') && itemText.includes('chocolate')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('vanilla choco'));
    } else if (itemText.includes('mississippi mud')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('mississippi'));
    } else if (itemText.includes('hazelnut')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('hazelnut'));
    } else if (itemText.includes('dubai')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('dubai'));
    } else if (itemText.includes('mango')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('mango'));
    } else if (itemText.includes('cotton candy')) {
      matched = sticks.find(i => i.flavour.toLowerCase().includes('cotton candy'));
    }
    if (matched) return [{ itemId: matched.id, deductQty: qty * mult }];
  }

  // 5. Bakery & Waffles (including Sundaes that consume 1 bakery unit)
  const findBakery = (needle: string) =>
    items.find(i => i.category_group === 'Bakery & Waffles' && i.item_name.toLowerCase().includes(needle));

  if (itemText.includes('lava cake')) {
    const m = findBakery('lava cake');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }
  if (itemText.includes('walnut brownie')) {
    const m = findBakery('walnut brownie');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }
  if ((itemText.includes('fudge brownie') || itemText.includes('sizzling brownie') || itemText.includes('chocolate brownie')) && !itemText.includes('walnut')) {
    const m = findBakery('chocolate brownie');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }
  if (itemText.includes('tiramisu') && itemText.includes('cheesecake')) {
    const m = findBakery('tiramisu cheesecake');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }
  if (itemText.includes('classic cheesecake') || itemText.includes('cheesecake classic')) {
    const m = items.find(i => i.category_group === 'Bakery & Waffles' && i.item_name.toLowerCase() === 'cheesecake');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }
  if (itemText.includes('blueberry') && itemText.includes('muffin')) {
    const m = findBakery('blueberry muffin');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }
  if ((itemText.includes('choco') || itemText.includes('chocolate')) && itemText.includes('muffin')) {
    const m = findBakery('choco muffin');
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }

  // 6. 200ml Milkshake Bottles
  if (itemText.includes('milkshake') && (itemText.includes('200 ml') || itemText.includes('200ml'))) {
    const m = items.find(i => i.item_name.toLowerCase().includes('200ml milkshake'));
    if (m) return [{ itemId: m.id, deductQty: qty }];
  }

  return [];
}

/**
 * Computes live non-bulk stock on hand for each item:
 *   live_qty = max(0, baseline_qty + inward_after_baseline - outward_after_baseline - sold_after_baseline)
 */
export function computeLiveNonBulkStock(opts: {
  items: NonBulkStockItem[];
  movements: NonBulkMovement[];
  salesRows: RistaSaleRow[];
}): NonBulkLiveRow[] {
  const { items, movements, salesRows } = opts;

  const inwardByItem: Record<string, number> = {};
  const outwardByItem: Record<string, number> = {};
  const soldByItem: Record<string, number> = {};

  const baselineById: Record<string, string> = {};
  for (const item of items) {
    baselineById[item.id] = item.baseline_date || '2026-12-06';
  }

  for (const mv of movements) {
    const baseDate = baselineById[mv.nonbulk_item_id];
    if (!baseDate || mv.entry_date <= baseDate) continue;
    const q = Number(mv.quantity) || 0;
    if (q <= 0) continue;
    if (mv.movement === 'received' || mv.movement === 'transfer_in') {
      inwardByItem[mv.nonbulk_item_id] = (inwardByItem[mv.nonbulk_item_id] || 0) + q;
    } else {
      outwardByItem[mv.nonbulk_item_id] = (outwardByItem[mv.nonbulk_item_id] || 0) + q;
    }
  }

  for (const sale of salesRows) {
    const matches = matchRistaLineToNonBulk(sale, items);
    for (const m of matches) {
      const baseDate = baselineById[m.itemId];
      if (!baseDate || sale.entry_date <= baseDate) continue;
      soldByItem[m.itemId] = (soldByItem[m.itemId] || 0) + m.deductQty;
    }
  }

  return items.map(item => {
    const baseQty = Number(item.quantity) || 0;
    const inward = inwardByItem[item.id] || 0;
    const outward = outwardByItem[item.id] || 0;
    const sold = soldByItem[item.id] || 0;
    const liveQty = Math.max(0, Math.round((baseQty + inward - outward - sold) * 100) / 100);
    const liveVal = computeNonBulkValue(liveQty, item.pack_size, item.tjuk_price, item.include_in_value);
    return {
      ...item,
      inward_qty: inward,
      outward_qty: outward,
      sold_qty: sold,
      live_qty: liveQty,
      live_value: liveVal,
    };
  });
}
