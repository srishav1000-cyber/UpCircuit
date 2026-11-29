'use client';

import { useEffect, useState } from 'react';
import { DEMO_HOLD_MS, DEMO_RAMP_MS } from '@/lib/offmarketSimulator';
import { getNotify } from '@/lib/notifyStore';

const TOTAL = DEMO_RAMP_MS + DEMO_HOLD_MS;

/** "Alarm: …" label for the configured sound (pure, for tests) */
export const chimeLabel = (audioOn: boolean, sound: 'default' | 'arpeggio'): string => (!audioOn ? 'muted' : sound === 'arpeggio' ? 'arpeggio' : 'siren (LC) / chime (UC)');
/** 0–100 progress of a demo run */
export const simProgress = (elapsedMs: number): number => Math.max(0, Math.min(100, Math.round((elapsedMs / TOTAL) * 100)));

/** Compact top-centre bar shown above whatever screen is active while the ⚡ Demo Circuit Simulator runs. */
export function SimulatorStatusBar({ active, symbols, audioOn, hits, onOpenLog, onStop }: { active: boolean; symbols: string[]; audioOn: boolean; hits: number; onOpenLog: () => void; onStop: () => void }) {
  const [el, setEl] = useState(0);
  useEffect(() => {
    if (!active) { setEl(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => setEl(Date.now() - t0), 250);
    return () => clearInterval(id);
  }, [active]);
  if (!active) return null;
  const pct = simProgress(el);
  return (
    <div role="status" data-testid="sim-status-bar" className="fixed left-1/2 top-2 z-[60] flex max-w-[calc(100vw-1rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-warn/50 bg-panel px-3 py-1 text-[11px] text-ink shadow-xl">
      <span className="font-bold text-warn">⚡ DEMO SIMULATOR</span>
      <span className="hidden truncate text-muted sm:inline">{symbols.join(' · ')}</span>
      <span className="h-1.5 w-20 overflow-hidden rounded bg-line" aria-label={`Progress ${pct}%`}><span className="block h-full bg-warn" style={{ width: `${pct}%` }} /></span>
      <span className="num w-8 text-right">{pct}%</span>
      <span className="hidden text-muted md:inline" data-testid="sim-chime">🔔 {chimeLabel(audioOn, getNotify().sound)}</span>
      <span className="num text-muted">{hits} hit{hits === 1 ? '' : 's'}</span>
      <button type="button" onClick={onOpenLog} data-testid="sim-open-log" className="rounded-full bg-accent px-2 py-0.5 font-semibold text-white">Open Hit Log</button>
      <button type="button" onClick={onStop} aria-label="Stop simulator" className="text-muted hover:text-ink">✕</button>
    </div>
  );
}
