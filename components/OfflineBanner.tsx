import { ModeSwitch } from '@/components/ModeSwitch';
import { offlineText, type OfflineInfo } from '@/lib/offlineDemo';

/**
 * Provenance strip shown while no market source answers (lib/offlineDemo.ts). 'demo' = deterministic simulated data, 'saved' = the last real
 * snapshot. Amber, always visible, with a manual retry — the terminal itself never dead-ends or spins.
 */
export function OfflineBanner({ info, onRetry, onDemo }: { info: OfflineInfo | null; onRetry: () => void; onDemo?: (demo: boolean) => void }) {
  if (!info) return null;
  return (
    <div className="border-b border-warn/40 bg-panel">
    <div role="status" data-testid="offline-banner" data-kind={info.kind} className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-warn/15 px-3 py-1.5 text-[12px] text-warn">
      <span className="rounded bg-warn px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-black">{info.reason === 'manual' ? '[Anchored Demo Data]' : info.kind === 'demo' ? '[Offline Demo Data]' : '[Saved Snapshot]'}</span>
      <span className="min-w-0 flex-1 leading-snug">{offlineText(info)}{info.reason === 'manual' ? '' : ' Reconnecting automatically.'}</span>
      {onDemo && <ModeSwitch demo={info.reason === 'manual'} onChange={onDemo} />}
      <button onClick={onRetry} data-testid="offline-retry" className="shrink-0 rounded border border-warn/60 px-2 py-0.5 text-[11px] font-semibold hover:bg-warn/20">{info.reason === 'manual' ? 'Back to Live feed' : 'Retry now'}</button>
    </div>
    </div>
  );
}
