'use client';

import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from '@/hooks/useAuth';
import { useNotifySync } from '@/hooks/useNotify';
import { useCloud } from '@/hooks/useCloud';
import { SettingsModal, type SettingsTab } from '@/components/SettingsModal';
import { ProfileOnboarding } from '@/components/ProfileOnboarding';
import { DeleteAccount } from '@/components/DeleteAccount';
import { getNotify } from '@/lib/notifyStore';
import { appPath } from '@/lib/appUrl';
import { TerminalSkeleton } from '@/components/TerminalSkeleton';

export default function SettingsPage() {
  return (
    <AuthProvider>
      <SettingsGate />
    </AuthProvider>
  );
}

function SettingsGate() {
  const { user, ready } = useAuth();
  if (!ready) return <TerminalSkeleton message="Loading your settings…" />;
  // signed out (guest / offline demo): a clean read-only preferences view instead of a redirect
  return user ? <Settings /> : <GuestSettings />;
}

/** Read-only demo / guest preferences: the defaults every new account starts from. Nothing here is saved. */
function GuestSettings() {
  const n = getNotify();
  const rows: [string, string][] = [
    ['Account', 'Guest (not signed in)'],
    ['Web push alerts', n.push ? 'On' : 'Off'],
    ['Email circuit alerts', n.email ? 'On' : 'Off'],
    ['Audio alarm chimes', n.audio ? 'On' : 'Off'],
    ['Alarm sound', n.sound === 'arpeggio' ? 'Arpeggio' : 'Default'],
    ['Alarm volume', `${Math.round(n.volume * 100)}%`],
    ['Landing page', n.landing === 'home' ? 'Home' : 'Terminal'],
    ['Layout density', n.density === 'compact' ? 'Compact' : 'Comfortable'],
    ['Data mode', 'Live feed by default; Live / Demo switch in the top bar (demo data is anchored on the last real prices and always labelled)'],
  ];
  return (
    <div className="min-h-screen bg-bg px-4 py-6 text-ink sm:py-10">
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4" data-testid="settings-guest">
        <a href={appPath('/')} data-testid="settings-back" className="self-start rounded-lg border border-line px-3 py-1.5 text-sm font-semibold hover:bg-line">← Terminal</a>
        <section className="rounded-xl border border-line bg-panel p-4">
          <h1 className="text-lg font-bold">Settings — demo / guest preferences</h1>
          <p className="mt-1 text-[13px] text-muted">Read-only: you are not signed in, so nothing here can be changed or saved. Sign in to edit your profile, alerts and cloud sync.</p>
          <dl className="mt-3 divide-y divide-line text-[13px]">
            {rows.map(([k, v]) => (
              <div key={k} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
                <dt className="text-muted">{k}</dt>
                <dd className="font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
          <a href={appPath('/login?next=/settings')} data-testid="settings-signin" className="mt-4 inline-block rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-black">Sign in to edit</a>
        </section>
      </main>
    </div>
  );
}

function Settings() {
  useNotifySync();
  useCloud();
  const [tab, setTab] = useState<SettingsTab>('profile');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t === 'profile' || t === 'alerts' || t === 'market' || t === 'cloud') setTab(t);
  }, []);
  return (
    <div className="min-h-screen bg-bg px-4 py-6 text-ink sm:py-10">
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <a href={appPath('/')} data-testid="settings-back" className="self-start rounded-lg border border-line px-3 py-1.5 text-sm font-semibold hover:bg-line">← Terminal</a>
        <SettingsModal inline initialTab={tab} />
        <ProfileOnboarding />
        <section className="rounded-xl border border-line bg-panel p-4" data-testid="settings-delete-account">
          <h2 className="text-sm font-bold">Delete account</h2>
          <p className="mt-1 text-[12px] text-muted">Permanently erase this account, its saved profile, watchlists and alert rules, and this browser&apos;s copy of your data.</p>
          <DeleteAccount className="mt-3" />
        </section>
      </main>
    </div>
  );
}
