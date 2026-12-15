'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import styles from '../flavours/flavours.module.css';
import {
  PANCAKES_BRAND_ID,
  PancakeMenuRecipe,
  PancakePrepRecipe,
  PancakeSalesLine,
  PrepIngredient,
  MenuRecipeIngredient,
} from '@/lib/pancakes';
import { istDate, addDays } from '@/lib/dates';

type Category = { id: string; name: string; sort_order: number };
type Store = { id: string; name: string };
type TrackedItem = {
  id: string;
  name: string;
  category_id: string;
  uom: 'grams' | 'ml' | 'pieces';
  full_box_grams: number | null;
  allowance_percent: number | null;
  tasting_allowance_grams: number | null;
  count_frequency: string;
  is_active: boolean;
};

type Tab = 'recipes' | 'items' | 'matching';
const TABS: { id: Tab; label: string }[] = [
  { id: 'recipes', label: '⚖️ Recipes & Grammage' },
  { id: 'items', label: '🥞 Tracked Items & allowance' },
  { id: 'matching', label: '🔗 Rista sales matching' },
];

const PRODUCT_TYPES = ['Pancake', 'Gourmet Pancake', 'Waffle', 'Pocket Waffle', 'Waffle Cake', 'French Crepe', 'Milkshake', 'Sundae', 'Add-On', 'Other'];

export function PancakesSetup({ initialTab }: { initialTab?: Tab }) {
  const [supabase] = useState(() => createClient());
  const [tab, setTab] = useState<Tab>(initialTab || 'items');
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);

  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<TrackedItem[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [prepRecipes, setPrepRecipes] = useState<PancakePrepRecipe[]>([]);
  const [menuRecipes, setMenuRecipes] = useState<PancakeMenuRecipe[]>([]);

  // Tab 2 (Tracked Items) state
  const [search, setSearch] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [form, setForm] = useState({
    name: '',
    category_id: '',
    uom: 'grams' as 'grams' | 'ml' | 'pieces',
    pack_size: '',
    allowance_percent: '5',
    floor_grams: '15',
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameEdits, setNameEdits] = useState<Record<string, string>>({});
  const [allowEdits, setAllowEdits] = useState<Record<string, string>>({});
  const [floorEdits, setFloorEdits] = useState<Record<string, string>>({});
  const [packEdits, setPackEdits] = useState<Record<string, string>>({});

  // Tab 1 (Recipes) state
  const [recipeTypeFilter, setRecipeTypeFilter] = useState<string>('All');
  const [recipeSearch, setRecipeSearch] = useState('');
  const [addingRecipe, setAddingRecipe] = useState(false);
  const [newRecipe, setNewRecipe] = useState({
    product_type: 'Pancake',
    product_name: '',
    serving_size: '12 Pc',
    alsoCreateHalf: true,
    match_words: '',
    ingredients: [] as MenuRecipeIngredient[],
  });
  const [editingRecipeId, setEditingRecipeId] = useState<string | null>(null);
  const [recipeIngEdits, setRecipeIngEdits] = useState<MenuRecipeIngredient[]>([]);
  const [recipeKwEdit, setRecipeKwEdit] = useState('');

  // Tab 3 (Rista Sales Matching) state
  const [matchStoreId, setMatchStoreId] = useState('');
  const [matchFrom, setMatchFrom] = useState(() => addDays(istDate(), -14));
  const [matchTo, setMatchTo] = useState(() => istDate());
  const [salesLines, setSalesLines] = useState<PancakeSalesLine[]>([]);
  const [loadingLines, setLoadingLines] = useState(false);

  const notify = (text: string, ok = true) => {
    setToast({ text, ok });
    setTimeout(() => setToast(null), 3200);
  };

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    const [{ data: prof }, { data: catRows }, { data: storeRows }, { data: prepRows }, { data: menuRows }] = await Promise.all([
      supabase.from('profiles').select('role, can_edit').eq('id', user?.id || '').maybeSingle(),
      supabase.from('item_categories').select('id, name, sort_order')
        .eq('brand_id', PANCAKES_BRAND_ID)
        .in('name', ['Spreads & Chocolates', 'Syrups & Compotes', 'Toppings & Garnishes', 'Base & Dairy', 'Prepared Batters'])
        .order('sort_order'),
      supabase.from('stores').select('id, name').eq('brand_id', PANCAKES_BRAND_ID).eq('is_active', true).order('name'),
      supabase.from('pancake_prep_recipes')
        .select('id, brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients')
        .eq('brand_id', PANCAKES_BRAND_ID)
        .order('code'),
      supabase.from('pancake_menu_recipes')
        .select('id, brand_id, product_type, product_name, serving_size, match_words, ingredients, is_active')
        .eq('brand_id', PANCAKES_BRAND_ID)
        .eq('is_active', true)
        .order('product_type')
        .order('product_name')
        .order('serving_size'),
    ]);

    const cats = (catRows || []) as Category[];
    const { data: itemRows } = cats.length
      ? await supabase.from('items')
          .select('id, name, category_id, uom, full_box_grams, allowance_percent, tasting_allowance_grams, count_frequency, is_active')
          .in('category_id', cats.map(c => c.id))
          .order('name')
      : { data: [] };

    setCanEdit(prof?.role === 'super_admin' || (prof?.role === 'admin' && Boolean(prof?.can_edit)));
    setCategories(cats);
    setItems(((itemRows || []) as TrackedItem[]).map(i => ({
      ...i,
      full_box_grams: i.full_box_grams === null ? null : Number(i.full_box_grams),
      allowance_percent: i.allowance_percent === null ? null : Number(i.allowance_percent),
      tasting_allowance_grams: i.tasting_allowance_grams === null ? null : Number(i.tasting_allowance_grams),
    })));
    setStores((storeRows || []) as Store[]);
    setMatchStoreId(prev => prev || storeRows?.[0]?.id || '');
    setPrepRecipes(((prepRows || []) as unknown as PancakePrepRecipe[]).map(r => ({
      ...r,
      output_grams_per_unit: Number(r.output_grams_per_unit) || 0,
      ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
    })));
    setMenuRecipes(((menuRows || []) as unknown as PancakeMenuRecipe[]).map(r => ({
      ...r,
      ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
    })));
    setForm(f => ({ ...f, category_id: f.category_id || cats[0]?.id || '' }));
    setLoading(false);
  }, [supabase]);

  useEffect(() => { load(); }, [load]);

  const loadSalesLines = useCallback(async () => {
    if (!matchStoreId) return;
    setLoadingLines(true);
    const { data, error } = await supabase.rpc('pancake_sales_lines', {
      p_store_id: matchStoreId,
      p_from: matchFrom,
      p_to: matchTo,
    });
    setLoadingLines(false);
    if (error) {
      notify('Could not load sales lines: ' + error.message, false);
      return;
    }
    setSalesLines((data || []) as PancakeSalesLine[]);
  }, [supabase, matchStoreId, matchFrom, matchTo]);

  useEffect(() => {
    if (tab === 'matching') loadSalesLines();
  }, [tab, loadSalesLines]);

  // ---- Tab 2 Actions (Items) ----
  const addItem = async () => {
    const name = form.name.trim();
    if (!name || !form.category_id) { notify('Enter an item name and pick a category', false); return; }
    if (items.some(i => i.name.toLowerCase() === name.toLowerCase())) {
      notify('This item already exists — use "Bring back" if it was removed', false);
      return;
    }
    const cat = categories.find(c => c.id === form.category_id);
    const packNum = form.pack_size.trim() ? Number(form.pack_size) : null;
    setSaving(true);
    const { error } = await supabase.from('items').insert({
      category_id: form.category_id,
      name,
      uom: form.uom,
      purchase_unit_name: form.uom === 'ml' ? 'lt' : form.uom === 'pieces' ? 'Nos' : 'kg',
      purchase_unit_qty: form.uom === 'pieces' ? 1 : 1000,
      rista_unit: form.uom === 'ml' ? 'lt' : form.uom === 'pieces' ? 'Nos' : 'kg',
      stock_group: cat?.name || 'Other',
      tare_grams: 0,
      full_box_grams: packNum && packNum > 0 ? packNum : null,
      allowance_percent: Number(form.allowance_percent) || 5,
      tasting_allowance_grams: Number(form.floor_grams) || 15,
      count_frequency: 'daily',
      is_daily_tracked: true,
      is_active: true,
    });
    setSaving(false);
    if (error) { notify('Could not add: ' + error.message, false); return; }
    setForm(f => ({ ...f, name: '', pack_size: '' }));
    notify(`${name} added — first closing weigh will auto-start tracking for the next day`);
    load();
  };

  const toggleActive = async (i: TrackedItem, active: boolean) => {
    if (!active && !confirm(`Remove "${i.name}" from daily tracking? Past records are kept.`)) return;
    const { error } = await supabase.from('items').update({
      is_active: active,
      count_frequency: active ? 'daily' : 'none',
      is_daily_tracked: active,
    }).eq('id', i.id);
    if (error) { notify('Could not update: ' + error.message, false); return; }
    notify(active ? `${i.name} is back in daily tracking` : `${i.name} removed`);
    load();
  };

  const saveName = async (i: TrackedItem) => {
    const v = (nameEdits[i.id] ?? '').trim();
    setEditingId(null);
    if (!v || v === i.name) return;
    const { error } = await supabase.from('items').update({ name: v }).eq('id', i.id);
    if (error) notify('Could not rename: ' + error.message, false);
    else { notify(`Renamed to ${v}`); load(); }
  };

  const saveItemField = async (i: TrackedItem, patch: Partial<TrackedItem>, msg: string) => {
    const { error } = await supabase.from('items').update(patch).eq('id', i.id);
    if (error) notify('Could not save: ' + error.message, false);
    else { notify(msg); load(); }
  };

  // ---- Tab 1 Actions (Prep & Menu Recipes) ----
  const savePrepRecipe = async (r: PancakePrepRecipe) => {
    setSaving(true);
    const { error } = await supabase.from('pancake_prep_recipes').update({
      output_grams_per_unit: r.output_grams_per_unit,
      ingredients: r.ingredients,
    }).eq('id', r.id);
    setSaving(false);
    if (error) notify('Could not save: ' + error.message, false);
    else notify(`${r.name} saved`);
  };

  const resolveIngredient = (name: string): { item_id: string | null; item_name: string } => {
    const trimmed = name.trim();
    const match = items.find(x => x.name.toLowerCase() === trimmed.toLowerCase());
    return { item_id: match ? match.id : null, item_name: match ? match.name : trimmed };
  };

  const saveNewMenuRecipe = async () => {
    const pname = newRecipe.product_name.trim();
    if (!pname) { notify('Enter a flavour / product name', false); return; }
    const cleanIngs = newRecipe.ingredients
      .map(x => ({ ...resolveIngredient(x.item_name), grams: Number(x.grams) || 0 }))
      .filter(x => x.item_name && x.grams > 0);
    if (!cleanIngs.length) { notify('Add at least one ingredient with grams > 0', false); return; }

    const rowsToInsert = [
      {
        brand_id: PANCAKES_BRAND_ID,
        product_type: newRecipe.product_type,
        product_name: pname,
        serving_size: newRecipe.serving_size.trim() || '1 Pc',
        match_words: newRecipe.match_words.trim() || pname.toLowerCase(),
        ingredients: cleanIngs,
      },
    ];

    if (newRecipe.product_type === 'Pancake' && newRecipe.serving_size === '12 Pc' && newRecipe.alsoCreateHalf) {
      rowsToInsert.push({
        brand_id: PANCAKES_BRAND_ID,
        product_type: 'Pancake',
        product_name: pname,
        serving_size: '6 Pc',
        match_words: newRecipe.match_words.trim() || pname.toLowerCase(),
        ingredients: cleanIngs.map(ing => ({ ...ing, grams: Number((ing.grams / 2).toFixed(2)) })),
      });
    }

    setSaving(true);
    const { error } = await supabase.from('pancake_menu_recipes').insert(rowsToInsert);
    setSaving(false);
    if (error) { notify('Could not add flavour: ' + error.message, false); return; }
    setAddingRecipe(false);
    setNewRecipe({
      product_type: 'Pancake',
      product_name: '',
      serving_size: '12 Pc',
      alsoCreateHalf: true,
      match_words: '',
      ingredients: [],
    });
    notify(rowsToInsert.length > 1 ? `${pname} (12 Pc & 6 Pc) added` : `${pname} added`);
    load();
  };

  const saveEditedMenuRecipe = async (r: PancakeMenuRecipe) => {
    const cleanIngs = recipeIngEdits
      .map(x => ({ ...resolveIngredient(x.item_name), grams: Number(x.grams) || 0 }))
      .filter(x => x.item_name && x.grams > 0);
    setSaving(true);
    const { error } = await supabase.from('pancake_menu_recipes').update({
      match_words: recipeKwEdit.trim(),
      ingredients: cleanIngs,
    }).eq('id', r.id);
    setSaving(false);
    if (error) { notify('Could not save recipe: ' + error.message, false); return; }
    setEditingRecipeId(null);
    notify(`${r.product_name} (${r.serving_size}) updated`);
    load();
  };

  // ---- Tab 3 Actions (Rista Sales Mapping) ----
  const mapSalesLine = async (salesKey: string, recipeId: string | null, ignored: boolean) => {
    const { error } = await supabase.from('pancake_sales_map').upsert({
      brand_id: PANCAKES_BRAND_ID,
      sales_key: salesKey,
      recipe_id: ignored ? null : recipeId,
      ignored,
    }, { onConflict: 'brand_id,sales_key' });
    if (error) notify('Could not save mapping: ' + error.message, false);
    else { notify('Mapping saved'); loadSalesLines(); }
  };

  if (loading) return <div className={styles.container}>Loading 99 Pancakes setup…</div>;

  const activeItems = items.filter(i => i.is_active && i.count_frequency === 'daily');
  const term = search.trim().toLowerCase();
  const visibleItems = items.filter(i =>
    (showRemoved ? !(i.is_active && i.count_frequency === 'daily') : (i.is_active && i.count_frequency === 'daily')) &&
    (!term || i.name.toLowerCase().includes(term))
  );

  const visibleRecipes = menuRecipes.filter(r =>
    (recipeTypeFilter === 'All' || r.product_type === recipeTypeFilter) &&
    (!recipeSearch.trim() || `${r.product_name} ${r.product_type} ${r.serving_size}`.toLowerCase().includes(recipeSearch.trim().toLowerCase()))
  );

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>99 Pancakes Setup</h1>
          <p className={styles.subtitle}>
            {activeItems.length} daily tracked items weighed at closing (previous day&apos;s closing automatically carries forward as next day&apos;s opening; net weight in g/ml, pack + open for pack items like Milk Tetra).
            Allowance = % of sales/prep usage (with a small daily floor) before an item flags as <strong>Over Limit</strong>.
          </p>
        </div>
      </div>

      {!canEdit && (
        <div className={styles.notice}>View only. Ask the Super Admin to switch on &ldquo;Allowed to edit&rdquo; to make changes.</div>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0 0 1.25rem' }}>
        {TABS.map(t => (
          <button key={t.id} className={tab === t.id ? styles.primary : styles.secondary} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {/* ================= TAB 1: RECIPES & GRAMMAGE ================= */}
      {tab === 'recipes' && (
        <>
          <div className={styles.card}>
            <h2 className={styles.tierTitle}>
              🥣 In-Store Prep Recipes <span className={styles.count}>Nutella Cake/Pastry &amp; Batter Ratios</span>
            </h2>
            <p className={styles.subtitle} style={{ marginTop: 0 }}>
              Set exact grams once your staff confirm them. Batter recipes scale proportionally to whatever total grams of batter staff prepare each day.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
              {prepRecipes.map(r => {
                const isUnset =
                  ((r.output_item_id || r.code.endsWith('_batter')) ? r.output_grams_per_unit <= 0 : false) ||
                  r.ingredients.every(ing => Number(ing.grams_per_unit) <= 0);
                return (
                  <div
                    key={r.code}
                    style={{
                      padding: '0.85rem',
                      borderRadius: '10px',
                      border: isUnset ? '1px dashed var(--warning)' : '1px solid var(--border-color)',
                      background: 'var(--bg-secondary)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <strong style={{ fontSize: '0.95rem' }}>{r.code.startsWith('nutella') ? '🎂 ' : '🥣 '}{r.name}</strong>
                      {isUnset && <span style={{ fontSize: '0.75rem', color: 'var(--warning)', fontWeight: 600 }}>⏳ Not set yet</span>}
                    </div>

                    {(r.output_item_id || r.code.endsWith('_batter')) && (
                      <label className={styles.field} style={{ marginBottom: '0.45rem' }}>
                        Standard batch yield (g batter)
                        <input
                          type="number"
                          min="0"
                          step="any"
                          disabled={!canEdit}
                          value={r.output_grams_per_unit || ''}
                          placeholder="e.g. 2000"
                          onChange={e => setPrepRecipes(rs => rs.map(x => x.code === r.code ? { ...x, output_grams_per_unit: Number(e.target.value) || 0 } : x))}
                        />
                      </label>
                    )}

                    {r.ingredients.map((ing, idx) => (
                      <label key={ing.item_id} className={styles.field} style={{ marginBottom: '0.45rem' }}>
                        {ing.item_name} per {r.unit_label} (g)
                        <input
                          type="number"
                          min="0"
                          step="any"
                          disabled={!canEdit}
                          value={ing.grams_per_unit || ''}
                          placeholder="0"
                          onChange={e => setPrepRecipes(rs => rs.map(x => {
                            if (x.code !== r.code) return x;
                            const next: PrepIngredient[] = x.ingredients.map((g, i) => i === idx ? { ...g, grams_per_unit: Number(e.target.value) || 0 } : g);
                            return { ...x, ingredients: next };
                          }))}
                        />
                      </label>
                    ))}

                    {canEdit && (
                      <button className={styles.primary} style={{ marginTop: '0.35rem', width: '100%' }} disabled={saving} onClick={() => savePrepRecipe(r)}>
                        Save {r.name}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className={styles.card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <h2 className={styles.tierTitle} style={{ margin: 0 }}>
                📖 Menu Item Grammage <span className={styles.count}>{menuRecipes.length} recipes</span>
              </h2>
              {canEdit && (
                <button
                  className={styles.primary}
                  onClick={() => {
                    setAddingRecipe(a => !a);
                    if (!newRecipe.ingredients.length && activeItems.length) {
                      setNewRecipe(nr => ({ ...nr, ingredients: [{ item_id: activeItems[0].id, item_name: activeItems[0].name, grams: 0 }] }));
                    }
                  }}
                >
                  {addingRecipe ? 'Cancel' : '+ Add New Flavour / Product'}
                </button>
              )}
            </div>

            <datalist id="pancake-ingredient-options">
              {items.map(it => <option key={it.id} value={it.name} />)}
              <option value="White Chocolate Filling" />
              <option value="Cream Cheese" />
              <option value="Strawberry Compote" />
              <option value="Whip Cream" />
              <option value="Brownie Slab" />
              <option value="Red Velvet Batter" />
              <option value="Icing Sugar" />
              <option value="Oreo Crushed" />
              <option value="Kunafa Vermicelli" />
            </datalist>

            {addingRecipe && (
              <div style={{ padding: '0.9rem', borderRadius: '10px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', marginBottom: '1rem' }}>
                <div className={styles.formGrid}>
                  <label className={styles.field}>
                    Section / Product Type
                    <select
                      value={newRecipe.product_type}
                      onChange={e => {
                        const pt = e.target.value;
                        setNewRecipe({
                          ...newRecipe,
                          product_type: pt,
                          serving_size: pt === 'Pancake' ? '12 Pc' : '1 Pc',
                        });
                      }}
                    >
                      {PRODUCT_TYPES.map(pt => <option key={pt} value={pt}>{pt}</option>)}
                    </select>
                  </label>
                  <label className={styles.field}>
                    Flavour / Product Name
                    <input value={newRecipe.product_name} placeholder="e.g. Tiramisu Pancake / Nutella Shake" onChange={e => setNewRecipe({ ...newRecipe, product_name: e.target.value })} />
                  </label>
                  <label className={styles.field}>
                    Serving Size
                    <input value={newRecipe.serving_size} placeholder="12 Pc / 6 Pc / 1 Pc" onChange={e => setNewRecipe({ ...newRecipe, serving_size: e.target.value })} />
                  </label>
                  <label className={styles.field}>
                    Extra Rista Keywords (optional)
                    <input value={newRecipe.match_words} placeholder="comma separated" onChange={e => setNewRecipe({ ...newRecipe, match_words: e.target.value })} />
                  </label>
                </div>

                {newRecipe.product_type === 'Pancake' && newRecipe.serving_size === '12 Pc' && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.6rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={newRecipe.alsoCreateHalf}
                      onChange={e => setNewRecipe({ ...newRecipe, alsoCreateHalf: e.target.checked })}
                    />
                    Also auto-create <strong>6 Pc</strong> version (half grammage)
                  </label>
                )}

                <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  <strong style={{ fontSize: '0.85rem' }}>
                    Ingredients &amp; Grammage <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>(pick a tracked item or type any untracked ingredient name)</span>
                  </strong>
                  {newRecipe.ingredients.map((ing, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        className={styles.search}
                        style={{ flex: 1, minWidth: 200 }}
                        list="pancake-ingredient-options"
                        placeholder="Ingredient name (e.g. Nutella Chocolate, White Chocolate Filling)"
                        value={ing.item_name}
                        onChange={e => {
                          const resolved = resolveIngredient(e.target.value);
                          setNewRecipe(nr => ({
                            ...nr,
                            ingredients: nr.ingredients.map((g, i) => i === idx ? { ...g, item_id: resolved.item_id, item_name: e.target.value } : g),
                          }));
                        }}
                      />
                      <input
                        className={styles.search}
                        style={{ width: 110, flex: 'none' }}
                        type="number"
                        min="0"
                        step="any"
                        placeholder="g / ml"
                        value={ing.grams || ''}
                        onChange={e => setNewRecipe(nr => ({
                          ...nr,
                          ingredients: nr.ingredients.map((g, i) => i === idx ? { ...g, grams: Number(e.target.value) || 0 } : g),
                        }))}
                      />
                      <button
                        type="button"
                        className={styles.secondary}
                        onClick={() => setNewRecipe(nr => ({ ...nr, ingredients: nr.ingredients.filter((_, i) => i !== idx) }))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.35rem' }}>
                    <button
                      type="button"
                      className={styles.secondary}
                      onClick={() => {
                        setNewRecipe(nr => ({
                          ...nr,
                          ingredients: [...nr.ingredients, { item_id: null, item_name: '', grams: 0 }],
                        }));
                      }}
                    >
                      + Add ingredient
                    </button>
                    <button type="button" className={styles.primary} disabled={saving} onClick={saveNewMenuRecipe}>
                      Save Flavour
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className={styles.toolbar} style={{ marginBottom: '0.75rem' }}>
              <select className={styles.search} style={{ maxWidth: 170, flex: 'none' }} value={recipeTypeFilter} onChange={e => setRecipeTypeFilter(e.target.value)}>
                <option value="All">All types</option>
                {PRODUCT_TYPES.map(pt => <option key={pt} value={pt}>{pt}</option>)}
              </select>
              <input className={styles.search} placeholder="Search menu item…" value={recipeSearch} onChange={e => setRecipeSearch(e.target.value)} />
            </div>

            {visibleRecipes.map(r => (
              <div key={r.id} className={styles.row} style={{ flexDirection: editingRecipeId === r.id ? 'column' : undefined, alignItems: editingRecipeId === r.id ? 'stretch' : undefined }}>
                {editingRecipeId === r.id ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <strong>{r.product_name} ({r.serving_size})</strong>
                    <label className={styles.field}>
                      Extra Rista keywords (comma separated)
                      <input value={recipeKwEdit} onChange={e => setRecipeKwEdit(e.target.value)} />
                    </label>
                    {recipeIngEdits.map((ing, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                          className={styles.search}
                          list="pancake-ingredient-options"
                          placeholder="Ingredient name"
                          value={ing.item_name}
                          onChange={e => {
                            const resolved = resolveIngredient(e.target.value);
                            setRecipeIngEdits(list => list.map((g, i) => i === idx ? { ...g, item_id: resolved.item_id, item_name: e.target.value } : g));
                          }}
                        />
                        <input
                          className={styles.search}
                          style={{ width: 95, flex: 'none' }}
                          type="number"
                          min="0"
                          step="any"
                          value={ing.grams}
                          onChange={e => setRecipeIngEdits(list => list.map((g, i) => i === idx ? { ...g, grams: Number(e.target.value) || 0 } : g))}
                        />
                        <button className={styles.secondary} onClick={() => setRecipeIngEdits(list => list.filter((_, i) => i !== idx))}>✕</button>
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button className={styles.secondary} onClick={() => setRecipeIngEdits(list => [...list, { item_id: null, item_name: '', grams: 0 }])}>
                        + Ingredient
                      </button>
                      <button className={styles.primary} disabled={saving} onClick={() => saveEditedMenuRecipe(r)}>Save</button>
                      <button className={styles.secondary} onClick={() => setEditingRecipeId(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <span className={styles.name}>
                      {r.product_name} <span className={styles.count}>· {r.serving_size}</span>
                    </span>
                    <span className={styles.meta}>{r.product_type}</span>
                    <span className={styles.meta} style={{ flex: 2 }}>
                      {r.ingredients.map(ing => `${ing.item_name} ${ing.grams}g`).join(' · ')}
                    </span>
                    {canEdit && (
                      <button
                        className={styles.secondary}
                        onClick={() => {
                          setEditingRecipeId(r.id);
                          setRecipeIngEdits([...r.ingredients]);
                          setRecipeKwEdit(r.match_words || '');
                        }}
                      >
                        ✏️ Edit
                      </button>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* ================= TAB 2: TRACKED ITEMS & ALLOWANCE ================= */}
      {tab === 'items' && (
        <>
          {canEdit && (
            <div className={styles.card}>
              <h2 className={styles.tierTitle}>
                Add a tracked item <span className={styles.count}>First closing weigh auto-starts tracking for next day</span>
              </h2>
              <div className={styles.formGrid}>
                <label className={styles.field}>
                  Item name
                  <input
                    value={form.name}
                    placeholder="e.g. White Chocolate"
                    onChange={e => setForm({ ...form, name: e.target.value })}
                    onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
                  />
                </label>
                <label className={styles.field}>
                  Category
                  <select value={form.category_id} onChange={e => setForm({ ...form, category_id: e.target.value })}>
                    {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
                <label className={styles.field}>
                  Unit
                  <select value={form.uom} onChange={e => setForm({ ...form, uom: e.target.value as 'grams' | 'ml' | 'pieces' })}>
                    <option value="grams">grams (net weight)</option>
                    <option value="ml">ml (liquid / tetra)</option>
                    <option value="pieces">pieces</option>
                  </select>
                </label>
                <label className={styles.field}>
                  Pack size (optional, e.g. 1000 for Tetra)
                  <input
                    type="number"
                    min="0"
                    placeholder="leave blank for net weight only"
                    value={form.pack_size}
                    onChange={e => setForm({ ...form, pack_size: e.target.value })}
                  />
                </label>
                <button className={styles.primary} onClick={addItem} disabled={saving}>
                  {saving ? 'Adding…' : '+ Add item'}
                </button>
              </div>
            </div>
          )}

          <div className={styles.toolbar}>
            <input className={styles.search} placeholder="Search tracked item…" value={search} onChange={e => setSearch(e.target.value)} />
            <label className={`${styles.field} ${styles.check}`} style={{ paddingBottom: 0 }}>
              <input type="checkbox" checked={showRemoved} onChange={e => setShowRemoved(e.target.checked)} />
              Show removed
            </label>
          </div>

          {categories.map(cat => {
            const list = visibleItems.filter(i => i.category_id === cat.id);
            if (!list.length) return null;
            return (
              <div key={cat.id} className={styles.card}>
                <h2 className={styles.tierTitle}>
                  {cat.name} <span className={styles.count}>{list.length} {showRemoved ? 'removed' : 'active'}</span>
                </h2>
                {list.map(i => (
                  <div key={i.id} className={`${styles.row} ${i.is_active && i.count_frequency === 'daily' ? '' : styles.off}`}>
                    <span className={styles.name}>
                      {editingId === i.id ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                          <input
                            className={styles.search}
                            style={{ width: 180, minWidth: 0, flex: 'none', fontWeight: 600, padding: '0.35rem 0.5rem' }}
                            autoFocus
                            value={nameEdits[i.id] ?? i.name}
                            onChange={e => setNameEdits(a => ({ ...a, [i.id]: e.target.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') saveName(i); if (e.key === 'Escape') setEditingId(null); }}
                          />
                          <button className={styles.primary} style={{ padding: '0.3rem 0.6rem', fontSize: '0.8rem' }} onClick={() => saveName(i)}>Save</button>
                          <button className={styles.secondary} style={{ padding: '0.3rem 0.5rem', fontSize: '0.8rem' }} onClick={() => setEditingId(null)}>✕</button>
                        </span>
                      ) : (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                          <span>{i.name}</span>
                          {canEdit && (
                            <button
                              type="button"
                              className={styles.secondary}
                              style={{ padding: '0.15rem 0.45rem', fontSize: '0.75rem', lineHeight: 1 }}
                              onClick={() => { setEditingId(i.id); setNameEdits(a => ({ ...a, [i.id]: i.name })); }}
                            >
                              ✏️ Edit
                            </button>
                          )}
                        </span>
                      )}
                    </span>

                    <span className={styles.meta}>{i.uom}</span>

                    {/* Pack Size */}
                    {canEdit ? (
                      <span className={styles.meta} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                        <input
                          className={styles.search}
                          style={{ width: 72, minWidth: 0, flex: 'none', textAlign: 'right' }}
                          type="number"
                          min="0"
                          placeholder="net"
                          title="Pack size (e.g. 1000 ml for Milk Tetra). Leave blank for net weight only."
                          value={packEdits[i.id] ?? (i.full_box_grams ? String(i.full_box_grams) : '')}
                          onChange={e => setPackEdits(p => ({ ...p, [i.id]: e.target.value }))}
                          onBlur={() => {
                            if (packEdits[i.id] === undefined) return;
                            const num = packEdits[i.id].trim() ? Number(packEdits[i.id]) : null;
                            setPackEdits(p => { const n = { ...p }; delete n[i.id]; return n; });
                            saveItemField(i, { full_box_grams: num && num > 0 ? num : null }, `${i.name}: pack size updated`);
                          }}
                        />
                        <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                          {i.full_box_grams ? `${i.uom}/pack` : 'net only'}
                        </span>
                      </span>
                    ) : (
                      <span className={styles.meta}>{i.full_box_grams ? `${i.full_box_grams} ${i.uom}/pack` : 'net weight'}</span>
                    )}

                    {/* Allowance % */}
                    {canEdit ? (
                      <span className={styles.meta} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                        <input
                          className={styles.search}
                          style={{ width: 58, minWidth: 0, flex: 'none', textAlign: 'right' }}
                          type="number"
                          min="0"
                          max="100"
                          step="0.5"
                          value={allowEdits[i.id] ?? String(i.allowance_percent ?? 5)}
                          onChange={e => setAllowEdits(a => ({ ...a, [i.id]: e.target.value }))}
                          onBlur={() => {
                            if (allowEdits[i.id] === undefined) return;
                            const pct = Math.max(0, Math.min(100, Number(allowEdits[i.id]) || 0));
                            setAllowEdits(a => { const n = { ...a }; delete n[i.id]; return n; });
                            saveItemField(i, { allowance_percent: pct }, `${i.name}: allowance set to ${pct}%`);
                          }}
                        />
                        <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>%</span>
                      </span>
                    ) : (
                      <span className={styles.meta}>{i.allowance_percent ?? 5}%</span>
                    )}

                    {/* Daily Floor g */}
                    {canEdit ? (
                      <span className={styles.meta} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                        <input
                          className={styles.search}
                          style={{ width: 58, minWidth: 0, flex: 'none', textAlign: 'right' }}
                          type="number"
                          min="0"
                          step="1"
                          value={floorEdits[i.id] ?? String(i.tasting_allowance_grams ?? 15)}
                          onChange={e => setFloorEdits(a => ({ ...a, [i.id]: e.target.value }))}
                          onBlur={() => {
                            if (floorEdits[i.id] === undefined) return;
                            const fl = Math.max(0, Number(floorEdits[i.id]) || 0);
                            setFloorEdits(a => { const n = { ...a }; delete n[i.id]; return n; });
                            saveItemField(i, { tasting_allowance_grams: fl }, `${i.name}: daily floor set to ${fl}`);
                          }}
                        />
                        <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>min {i.uom === 'ml' ? 'ml' : 'g'}</span>
                      </span>
                    ) : (
                      <span className={styles.meta}>min {i.tasting_allowance_grams ?? 15}</span>
                    )}

                    {canEdit && (
                      i.is_active && i.count_frequency === 'daily'
                        ? <button className={styles.danger} onClick={() => toggleActive(i, false)}>Remove</button>
                        : <button className={styles.secondary} onClick={() => toggleActive(i, true)}>Bring back</button>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}

      {/* ================= TAB 3: RISTA SALES MATCHING ================= */}
      {tab === 'matching' && (
        <div className={styles.card}>
          <h2 className={styles.tierTitle}>
            🔗 Rista Sales By Items Matching <span className={styles.count}>Maps POS lines → Recipes</span>
          </h2>
          <p className={styles.subtitle} style={{ marginTop: 0 }}>
            Check how uploaded Rista &ldquo;Sales By Items&rdquo; lines match your recipes. Nutella Cake &amp; Nutella Pastry are auto-ignored here because Nutella is deducted on prep day.
          </p>

          <div className={styles.toolbar} style={{ marginBottom: '1rem' }}>
            <select className={styles.search} style={{ maxWidth: 220 }} value={matchStoreId} onChange={e => setMatchStoreId(e.target.value)}>
              {stores.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input type="date" className={styles.search} style={{ maxWidth: 160 }} value={matchFrom} onChange={e => setMatchFrom(e.target.value)} />
            <input type="date" className={styles.search} style={{ maxWidth: 160 }} value={matchTo} onChange={e => setMatchTo(e.target.value)} />
            <button className={styles.secondary} onClick={loadSalesLines} disabled={loadingLines}>
              {loadingLines ? 'Loading…' : '🔄 Refresh'}
            </button>
          </div>

          {salesLines.length === 0 ? (
            <p className={styles.subtitle}>No Rista &ldquo;Sales By Items&rdquo; uploaded for this store &amp; date range yet.</p>
          ) : (
            salesLines.map(l => (
              <div key={l.sales_key} className={styles.row}>
                <span className={styles.name}>
                  {l.item_name}{l.variant ? ` (${l.variant})` : ''}
                  <span className={styles.count} style={{ marginLeft: '0.4rem' }}>× {l.quantity}</span>
                </span>
                <span className={styles.meta}>
                  {l.matched_by === 'saved' && '✓ Saved'}
                  {l.matched_by === 'auto' && '⚡ Auto'}
                  {l.matched_by === 'ignored' && '🚫 Ignored'}
                  {l.matched_by === 'none' && <strong style={{ color: 'var(--warning)' }}>❓ Unmatched</strong>}
                </span>
                {canEdit ? (
                  <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <select
                      className={styles.search}
                      style={{ maxWidth: 250 }}
                      value={l.matched_by === 'ignored' ? '__IGNORE__' : (l.recipe_id || '')}
                      onChange={e => {
                        const v = e.target.value;
                        if (v === '__IGNORE__') mapSalesLine(l.sales_key, null, true);
                        else if (v) mapSalesLine(l.sales_key, v, false);
                      }}
                    >
                      <option value="">— Pick recipe —</option>
                      <option value="__IGNORE__">🚫 Ignore (no tracked ingredients)</option>
                      {menuRecipes.map(r => (
                        <option key={r.id} value={r.id}>
                          [{r.product_type}] {r.product_name} ({r.serving_size})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <span className={styles.meta}>{l.recipe_name ? `${l.recipe_name} (${l.serving_size})` : '—'}</span>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {toast && <div className={`${styles.toast} ${toast.ok ? styles.ok : styles.err}`}>{toast.text}</div>}
    </div>
  );
}
