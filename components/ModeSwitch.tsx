/** Compact Live / Demo pill: one click between the live feed and anchored demo data (presenter switch). */
export function ModeSwitch({ demo, onChange, className = '' }: { demo: boolean; onChange: (demo: boolean) => void; className?: string }) {
  const seg = (on: boolean, active: boolean) => `px-2 py-0.5 text-[10px] font-bold transition-colors ${active ? (on ? 'bg-warn text-black' : 'bg-up/90 text-black') : 'text-muted hover:text-ink'}`;
  return (
    <div role="group" aria-label="Data mode" data-testid="mode-switch" data-mode={demo ? 'demo' : 'live'} title="Live Feed ⇄ Anchored Demo Data (prices anchored on the last real quotes; always labelled)" className={`inline-flex shrink-0 overflow-hidden rounded-full border border-line ${className}`}>
      <button type="button" aria-pressed={!demo} data-testid="mode-live" onClick={() => onChange(false)} className={seg(false, !demo)}>Live</button>
      <button type="button" aria-pressed={demo} data-testid="mode-demo" onClick={() => onChange(true)} className={seg(true, demo)}>Demo</button>
    </div>
  );
}
