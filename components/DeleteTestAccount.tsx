'use client';
import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { appPath } from '@/lib/appUrl';

/**
 * "Delete Test Account": removes the signed-in account (Supabase: POST /api/account/delete; demo account: the local record) so a test account can be
 * deleted and re-created during a live demo. Two-step confirmation; signs out and returns to the sign-in screen on success.
 */
export function DeleteTestAccount({ className = '', menu = false }: { className?: string; menu?: boolean }) {
  const { user, deleteAccount } = useAuth();
  const [step, setStep] = useState<'idle' | 'confirm' | 'busy'>('idle');
  const [msg, setMsg] = useState('');
  if (!user || user.id === 'guest') return null;
  const go = async () => {
    setStep('busy');
    const r = await deleteAccount();
    if (r.ok) window.location.assign(appPath('/'));
    else { setMsg(r.error); setStep('idle'); }
  };
  return (
    <div className={className} data-testid="delete-test-account">
      {step === 'idle' && (
        <button type="button" role={menu ? 'menuitem' : undefined} data-testid="delete-test-account-btn" onClick={() => { setMsg(''); setStep('confirm'); }}
          className={menu ? 'block w-full border-t border-line px-3 py-1.5 text-left text-[12px] text-down hover:bg-line' : 'rounded-md border border-down/40 px-3 py-1.5 text-[12px] font-semibold text-down hover:bg-down/10'}>
          🗑 Delete Test Account
        </button>
      )}
      {step !== 'idle' && (
        <div role="alertdialog" aria-label="Confirm account deletion" data-testid="delete-test-confirm" className={`${menu ? 'border-t border-line px-3 py-2' : 'rounded-md border border-down/40 p-3'} text-[12px] text-ink`}>
          Delete <b>{user.email}</b> and its local data? This cannot be undone — you can sign up again afterwards.
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={step === 'busy'} data-testid="delete-test-confirm-go" onClick={() => void go()} className="rounded-md bg-down px-3 py-1 text-[12px] font-bold text-white disabled:opacity-50">{step === 'busy' ? 'Deleting…' : 'Yes, delete'}</button>
            <button type="button" disabled={step === 'busy'} data-testid="delete-test-confirm-cancel" onClick={() => setStep('idle')} className="rounded-md border border-line px-3 py-1 text-[12px] hover:bg-line">Cancel</button>
          </div>
        </div>
      )}
      {msg && <p role="status" data-testid="delete-test-msg" className="px-3 pt-1 text-[11px] text-down">{msg}</p>}
    </div>
  );
}
