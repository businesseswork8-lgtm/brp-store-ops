'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { PANCAKES_BRAND_ID, PancakePrepRecipe, PrepIngredient } from '@/lib/pancakes';
import styles from '../super-admin.module.css';

export function PancakePrepSettings({ canEdit }: { canEdit: boolean }) {
  const [supabase] = useState(() => createClient());
  const [recipes, setRecipes] = useState<PancakePrepRecipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingCode, setSavingCode] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('pancake_prep_recipes')
      .select('id, brand_id, code, name, unit_label, output_item_id, output_grams_per_unit, ingredients')
      .eq('brand_id', PANCAKES_BRAND_ID)
      .order('code');

    setRecipes(((data || []) as unknown as PancakePrepRecipe[]).map(r => ({
      ...r,
      output_grams_per_unit: Number(r.output_grams_per_unit) || 0,
      ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
    })));
    setLoading(false);
  }, [supabase]);

  useEffect(() => { load(); }, [load]);

  const updateOutput = (code: string, val: string) => {
    setRecipes(rs => rs.map(r => r.code === code ? { ...r, output_grams_per_unit: Number(val) || 0 } : r));
  };

  const updateIngredient = (code: string, idx: number, val: string) => {
    setRecipes(rs => rs.map(r => {
      if (r.code !== code) return r;
      const next: PrepIngredient[] = r.ingredients.map((ing, i) =>
        i === idx ? { ...ing, grams_per_unit: Number(val) || 0 } : ing
      );
      return { ...r, ingredients: next };
    }));
  };

  const saveRecipe = async (r: PancakePrepRecipe) => {
    setSavingCode(r.code);
    setMessage(null);
    const { error } = await supabase
      .from('pancake_prep_recipes')
      .update({
        output_grams_per_unit: r.output_grams_per_unit,
        ingredients: r.ingredients,
      })
      .eq('id', r.id);

    setSavingCode(null);
    if (error) {
      setMessage(`Could not save ${r.name}: ${error.message}`);
    } else {
      setMessage(`✓ Saved ${r.name} recipe`);
      setTimeout(() => setMessage(null), 3000);
    }
  };

  if (loading || recipes.length === 0) return null;

  return (
    <div className={styles.card} style={{ marginBottom: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <h3 style={{ margin: 0 }}>🥣 99 Pancakes Prep Recipes (Nutella Cake &amp; Batters)</h3>
          <p className={styles.subtitle} style={{ margin: '0.2rem 0 0' }}>
            Configure exact grams used per cake or batter batch. Changes apply automatically to daily stock logging and variance reports.
          </p>
        </div>
        {message && <span style={{ fontSize: '0.85rem', fontWeight: 600, color: message.startsWith('✓') ? 'var(--success)' : 'var(--danger)' }}>{message}</span>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.85rem' }}>
        {recipes.map(r => (
          <div
            key={r.code}
            style={{
              padding: '0.85rem',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-secondary)',
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: '0.5rem' }}>
              {r.code === 'nutella_cake' ? '🎂 ' : '🥣 '}{r.name}
            </div>

            {r.output_item_id && (
              <div className={styles.fieldGroup} style={{ marginBottom: '0.5rem' }}>
                <label>Output batter yield per {r.unit_label} (grams)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={styles.input}
                  disabled={!canEdit}
                  value={r.output_grams_per_unit}
                  onChange={e => updateOutput(r.code, e.target.value)}
                />
              </div>
            )}

            {r.ingredients.map((ing, idx) => (
              <div key={ing.item_id} className={styles.fieldGroup} style={{ marginBottom: '0.45rem' }}>
                <label>{ing.item_name} per {r.unit_label} (grams)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={styles.input}
                  disabled={!canEdit}
                  value={ing.grams_per_unit}
                  onChange={e => updateIngredient(r.code, idx, e.target.value)}
                />
              </div>
            ))}

            {canEdit && (
              <button
                className={styles.primaryButton}
                style={{ marginTop: '0.4rem', width: '100%' }}
                disabled={savingCode === r.code}
                onClick={() => saveRecipe(r)}
              >
                {savingCode === r.code ? 'Saving…' : `Save ${r.name}`}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
