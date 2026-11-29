'use client';
import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { appPath } from '@/lib/appUrl';

/** The confirmation word must be typed exactly, in capitals. */
export const DELETE_WORD = 'DELETE';
export const isDeleteConfirmed = (typed: string): boolean => typed === DELETE_WORD;

/**
 * "Delete Account": permanently removes the signed-in account — Supabase: POST /api/account/delete (user_profiles, watchlists, alert_rules … then auth.users);
 * demo account: the local record. The red button stays disabled until `DELETE` is typed in capitals. Clears this browser's cache, signs out and returns to sign-in.
 */
export function DeleteAccount({ className = '', menu = false }: { className?: string; menu?: boolean }) {
  const { user, deleteAccount } = useAuth();
  const [step, setStep] = useState<'idle' | 'confirm' | 'busy'>('idle');
  const [typed, setTyped] = useState('');
  const [msg, setMsg] = useState('');
  if (!user || user.id === 'guest') return null;
  const go = async () => {
    if (!isDeleteConfirmed(typed)) return;
    setStep('busy');
    const r = await deleteAccount();
    if (r.ok) window.location.assign(appPath('/'));
    else { setMsg(r.error); setStep('confirm'); }
  };
  return (
    <div className={className} data-testid="delete-account">
      {step === 'idle' && (
        <button type="button" role={menu ? 'menuitem' : undefined} data-testid="delete-account-btn" onClick={() => { setMsg(''); setTyped(''); setStep('confirm'); }}
          className={menu ? 'block w-full border-t border-line px-3 py-1.5 text-left text-[12px] text-down hover:bg-line' : 'rounded-md border border-down/40 px-3 py-1.5 text-[12px] font-semibold text-down hover:bg-down/10'}>
          🗑 Delete Account
        </button>
      )}
      {step !== 'idle' && (
        <div role="alertdialog" aria-label="Confirm account deletion" data-testid="delete-account-confirm" className={`${menu ? 'border-t border-line px-3 py-2' : 'rounded-md border border-down/40 p-3'} text-[12px] text-ink`}>
          Permanently delete <b>{user.email || user.phone}</b>? Your profile, watchlists, alert rules and sign-in are erased and this browser&apos;s data is cleared. This cannot be undone.
          <label className="mt-2 block text-[11px] text-muted">Type <b className="text-ink">{DELETE_WORD}</b> (capitals) to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="delete-account-input" autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label="Type DELETE to confirm"
              className="mt-1 block w-full rounded-md border border-line bg-transparent px-2 py-1 text-[12px] text-ink outline-none focus:border-down" />
          </label>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={step === 'busy' || !isDeleteConfirmed(typed)} data-testid="delete-account-go" onClick={() => void go()} className="rounded-md bg-down px-3 py-1 text-[12px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">{step === 'busy' ? 'Deleting…' : 'Delete Account'}</button>
            <button type="button" disabled={step === 'busy'} data-testid="delete-account-cancel" onClick={() => { setStep('idle'); setTyped(''); }} className="rounded-md border border-line px-3 py-1 text-[12px] hover:bg-line">Cancel</button>
          </div>
        </div>
      )}
      {msg && <p role="status" data-testid="delete-account-msg" className="px-3 pt-1 text-[11px] text-down">{msg}</p>}
    </div>
  );
}
