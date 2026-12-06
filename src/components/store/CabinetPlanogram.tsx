'use client';

import React, { useMemo, useState } from 'react';
import { CabinetSide } from '@/lib/br';

export type PlanogramFlavour = {
  id: string;
  name: string;
  cabinet_side?: CabinetSide;
  cabinet_slot?: number | null;
};

type Props = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  flavours: PlanogramFlavour[];
  spotCheckIds?: Set<string>;
  onUpdated: () => void;
};

/**
 * Interactive 32-Display Dipping Cabinet Planogram (4 rows x 8 columns).
 * Left Side = Columns 1–4, Right Side = Columns 5–8.
 * Staff, Admin, and Super Admin can tap any slot to assign, swap, or clear a flavour anytime.
 */
export function CabinetPlanogram({ supabase, flavours, spotCheckIds, onUpdated }: Props) {
  const [activeSlot, setActiveSlot] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slotMap = useMemo(() => {
    const map = new Map<number, PlanogramFlavour>();
    for (const f of flavours) {
      if (f.cabinet_slot && f.cabinet_slot >= 1 && f.cabinet_slot <= 32) {
        map.set(f.cabinet_slot, f);
      }
    }
    return map;
  }, [flavours]);

  const activeFlavour = activeSlot ? slotMap.get(activeSlot) || null : null;

  const assignSlot = async (itemId: string, slot: number | null) => {
    setSaving(true);
    setError(null);
    const { error: err } = await supabase.rpc('update_br_cabinet_slot', {
      p_item_id: itemId,
      p_slot: slot,
    });
    setSaving(false);
    if (err) {
      setError(err.message);
      return;
    }
    setActiveSlot(null);
    setSearch('');
    onUpdated();
  };

  const filteredFlavours = useMemo(() => {
    const q = search.trim().toLowerCase();
    return flavours
      .filter(f => !q || f.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [flavours, search]);

  const rows = [0, 1, 2, 3];
  const cols = [0, 1, 2, 3, 4, 5, 6, 7];

  return (
    <div
      style={{
        padding: '0.9rem',
        borderRadius: '10px',
        background: 'var(--bg-secondary, rgba(255,255,255,0.03))',
        border: '1px solid var(--border-color, rgba(255,255,255,0.1))',
        marginBottom: '1rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.65rem' }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>🗺️ 32-Display Cabinet Planogram</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            Tap any slot to change or swap the flavour. Left Side = Cols 1–4 · Right Side = Cols 5–8.
          </div>
        </div>
        {spotCheckIds && spotCheckIds.size > 0 && (
          <span style={{ fontSize: '0.75rem', color: '#93c5fd', fontWeight: 600 }}>
            🌡️ = Today&apos;s temp spot-check
          </span>
        )}
      </div>

      {error && (
        <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(239,68,68,0.12)', color: '#fca5a5', fontSize: '0.8rem', marginBottom: '0.6rem' }}>
          Could not update slot: {error}
        </div>
      )}

      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: 680 }}>
          {/* Side Labels */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginBottom: '0.35rem', fontSize: '0.75rem', fontWeight: 700, textAlign: 'center' }}>
            <div style={{ padding: '0.25rem', borderRadius: '6px', background: 'rgba(59, 130, 246, 0.14)', color: '#93c5fd' }}>
              ◀ LEFT SIDE (Cols 1–4)
            </div>
            <div style={{ padding: '0.25rem', borderRadius: '6px', background: 'rgba(168, 85, 247, 0.14)', color: '#d8b4fe' }}>
              RIGHT SIDE (Cols 5–8) ▶
            </div>
          </div>

          {/* Customer Area Header */}
          <div style={{ textAlign: 'center', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', padding: '0.25rem', background: 'rgba(14, 165, 233, 0.18)', borderRadius: '6px 6px 0 0', color: '#7dd3fc' }}>
            CUSTOMER AREA
          </div>

          {/* 4x8 Grid */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', padding: '4px 0' }}>
            {rows.map(r => (
              <div key={r} style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr) 6px repeat(4, 1fr)', gap: '4px' }}>
                {cols.map(c => {
                  const slot = r * 8 + c + 1;
                  const flv = slotMap.get(slot);
                  const isSpot = flv ? spotCheckIds?.has(flv.id) : false;
                  const isLeft = c < 4;
                  const cell = (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => { setActiveSlot(slot); setSearch(''); setError(null); }}
                      style={{
                        minHeight: 54,
                        padding: '0.35rem 0.4rem',
                        borderRadius: '6px',
                        border: isSpot
                          ? '1.5px solid #60a5fa'
                          : flv
                            ? `1px solid ${isLeft ? 'rgba(59,130,246,0.35)' : 'rgba(168,85,247,0.35)'}`
                            : '1px dashed rgba(255,255,255,0.2)',
                        background: isSpot
                          ? 'rgba(59, 130, 246, 0.22)'
                          : flv
                            ? (isLeft ? 'rgba(59, 130, 246, 0.1)' : 'rgba(168, 85, 247, 0.1)')
                            : 'rgba(255,255,255,0.02)',
                        color: flv ? 'var(--text-primary)' : 'var(--text-secondary)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'center',
                        alignItems: 'center',
                        textAlign: 'center',
                        fontSize: '0.72rem',
                        lineHeight: 1.2,
                        position: 'relative',
                      }}
                      title={flv ? `${flv.name} (Slot ${slot} · ${isLeft ? 'Left' : 'Right'}) — Click to change` : `Slot ${slot} (Empty) — Click to assign`}
                    >
                      {isSpot && (
                        <span style={{ position: 'absolute', top: 2, right: 4, fontSize: '0.68rem' }}>🌡️</span>
                      )}
                      <span style={{ fontWeight: flv ? 600 : 400, opacity: flv ? 1 : 0.6 }}>
                        {flv ? flv.name : '+ Empty'}
                      </span>
                    </button>
                  );
                  if (c === 3) {
                    return (
                      <React.Fragment key={slot}>
                        {cell}
                        <div style={{ background: 'rgba(255,255,255,0.12)', borderRadius: '3px' }} />
                      </React.Fragment>
                    );
                  }
                  return cell;
                })}
              </div>
            ))}
          </div>

          {/* Staff Area Footer */}
          <div style={{ textAlign: 'center', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', padding: '0.25rem', background: 'rgba(14, 165, 233, 0.12)', borderRadius: '0 0 6px 6px', color: 'var(--text-secondary)' }}>
            STAFF AREA
          </div>
        </div>
      </div>

      {/* Slot Picker Modal */}
      {activeSlot !== null && (
        <div
          onClick={() => !saving && setActiveSlot(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '1rem',
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 420,
              maxHeight: '80vh',
              display: 'flex',
              flexDirection: 'column',
              background: 'var(--bg-primary, #141418)',
              border: '1px solid var(--border-color, rgba(255,255,255,0.15))',
              borderRadius: '12px',
              padding: '1rem',
              gap: '0.65rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>
                  Slot #{activeSlot} · {((activeSlot - 1) % 8) < 4 ? '◀ Left Side' : 'Right Side ▶'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  Current: <strong>{activeFlavour ? activeFlavour.name : 'Empty'}</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveSlot(null)}
                disabled={saving}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', fontSize: '1.1rem', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <input
              type="text"
              autoFocus
              placeholder="Search flavour…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              style={{
                width: '100%',
                padding: '0.55rem 0.75rem',
                borderRadius: '8px',
                border: '1px solid var(--border-color, rgba(255,255,255,0.15))',
                background: 'var(--bg-secondary, rgba(255,255,255,0.05))',
                color: 'var(--text-primary)',
                fontSize: '0.88rem',
              }}
            />

            {activeFlavour && (
              <button
                type="button"
                disabled={saving}
                onClick={() => assignSlot(activeFlavour.id, null)}
                style={{
                  padding: '0.45rem 0.7rem',
                  borderRadius: '6px',
                  border: '1px solid rgba(239,68,68,0.4)',
                  background: 'rgba(239,68,68,0.1)',
                  color: '#fca5a5',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                🗑️ Remove {activeFlavour.name} from this slot
              </button>
            )}

            <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.3rem', maxHeight: '45vh' }}>
              {filteredFlavours.map(f => {
                const isHere = f.cabinet_slot === activeSlot;
                return (
                  <button
                    key={f.id}
                    type="button"
                    disabled={saving || isHere}
                    onClick={() => assignSlot(f.id, activeSlot)}
                    style={{
                      padding: '0.5rem 0.7rem',
                      borderRadius: '6px',
                      border: isHere ? '1px solid #60a5fa' : '1px solid var(--border-color, rgba(255,255,255,0.08))',
                      background: isHere ? 'rgba(59,130,246,0.18)' : 'var(--bg-secondary, rgba(255,255,255,0.03))',
                      color: 'var(--text-primary)',
                      cursor: isHere ? 'default' : 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: '0.84rem',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ fontWeight: isHere ? 700 : 500 }}>{f.name}</span>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                      {isHere
                        ? 'Current'
                        : f.cabinet_slot
                          ? `Slot #${f.cabinet_slot}`
                          : 'Unassigned'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
