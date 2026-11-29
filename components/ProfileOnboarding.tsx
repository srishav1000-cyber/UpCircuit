'use client';
import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { normalizeIndianMobile, validateFullName, cleanFullName } from '@/lib/auth';
import { isEmail, isGmail, needsOnboarding, onboardingFields } from '@/lib/userProfile';

/** First sign-in (no saved full name yet): ask for the name — mobile and Gmail are optional — and save it to `user_profiles`. */
export function ProfileOnboarding() {
  const { user, saveProfile } = useAuth();
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [mail, setMail] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!needsOnboarding(user)) return null;
  const ask = onboardingFields(user); // from how they signed in: Mobile OTP → e-mail/Gmail only; E-mail / Google → mobile only
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const ne = validateFullName(name);
    if (ne) return setErr(ne);
    const phone = ask.mobile && mobile.trim() ? normalizeIndianMobile(mobile) : null;
    if (ask.mobile && mobile.trim() && !phone) return setErr('Enter a valid 10-digit Indian mobile number (starts with 6–9), or leave it blank.');
    const m = ask.email ? mail.trim() : '';
    if (m && !isEmail(m)) return setErr('Enter a valid email address (name@gmail.com), or leave it blank.');
    setBusy(true);
    const r = await saveProfile({ fullName: cleanFullName(name), ...(phone ? { phone, phoneVerified: false } : {}), ...(m ? { email: m, ...(isGmail(m) ? { gmailId: m } : {}) } : {}) });
    setBusy(false);
    if (!r.ok) setErr(r.error);
  };
  const inp = 'mt-1 w-full rounded-md border border-line bg-transparent px-3 py-2 text-[13px] text-ink outline-none focus:border-accent';
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Welcome to UpCircuit" data-testid="onboarding">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm rounded-2xl border border-line bg-panel p-5 text-ink shadow-2xl">
        <h2 className="text-base font-bold">Welcome to UpCircuit</h2>
        <p className="mt-1 text-[12px] text-muted">Tell us what to call you. Your profile is saved to your account.</p>
        <label className="mt-3 block text-[12px] font-semibold">Full name <span className="text-down">*</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="name" data-testid="onboarding-name" placeholder="e.g. Rishav Singh" className={inp} />
        </label>
        {ask.mobile && (
          <label className="mt-3 block text-[12px] font-semibold">Mobile number <span className="font-normal text-muted">(optional — verify later in Settings)</span>
            <input value={mobile} onChange={(e) => setMobile(e.target.value.replace(/[^\d\s+-]/g, ''))} inputMode="tel" autoComplete="tel" data-testid="onboarding-mobile" placeholder="10-digit mobile" className={inp} />
          </label>
        )}
        {ask.email && (
          <label className="mt-3 block text-[12px] font-semibold">Email / Gmail ID <span className="font-normal text-muted">(optional)</span>
            <input value={mail} onChange={(e) => setMail(e.target.value)} type="email" autoComplete="email" data-testid="onboarding-email" placeholder="name@gmail.com" className={inp} />
          </label>
        )}
        {err && <p role="alert" data-testid="onboarding-error" className="mt-3 rounded-md bg-down/10 px-3 py-2 text-[12px] text-down">{err}</p>}
        <button type="submit" disabled={busy} data-testid="onboarding-save" className="mt-4 w-full rounded-md bg-accent px-3 py-2 text-[13px] font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Continue'}</button>
      </form>
    </div>
  );
}
