'use client';

import { CircuitLogicCard } from '@/components/dashboards/CircuitLogicCard';
import { useState } from 'react';
import type { CloudClient } from '@/lib/cloud';
import { ROLE_INFO, can, opsTabs, type AppRole, type OpsTab } from '@/lib/rbac';
import { SurveillanceRegister } from './SurveillanceRegister';
import { OfflineSurveillance } from './dashboards/OfflineSurveillance';
import { SurveillanceWorkspace } from './dashboards/SurveillanceWorkspace';
import type { MarketEngine } from '@/lib/market';
import type { Instrument } from '@/lib/types';
import { AlertDeliveryLog } from './dashboards/AlertDeliveryLog';
import { FeedHealthStatus, type FeedHealthStatusProps } from './dashboards/FeedHealthStatus';
import { AlertRuleManager } from './AlertRuleManager';
import { AuditTrail } from './AuditTrail';
import { UserAdmin } from './UserAdmin';
import { AiSignoffs } from './AiSignoffs';
import { PredictionBacktest } from './PredictionBacktest';

type Tab = OpsTab | 'desk';
export interface DeskProps { engine: MarketEngine; symbol: string; version?: number; instruments?: Instrument[]; onSwitchSymbol?: (symbol: string) => void }
const LABEL: Record<Tab, string> = { desk: '◆ Surveillance desk', register: '🛡 Surveillance register', rules: '⏰ Alert rules', audit: '🔗 Audit trail', ai: '🤖 AI sign-offs', backtest: '📈 Prediction back-test', users: '👥 Users & roles' };

export function ComplianceWorkspace({ cloud, userId, role, onOpenStock, backtestSymbols = [], feed, desk }: { desk?: DeskProps; feed?: Omit<FeedHealthStatusProps, 'cloud' | 'variant' | 'className'>; cloud: CloudClient | null; userId: string | null; role: AppRole | null; onOpenStock: (s: string) => void; backtestSymbols?: string[] }) {
  const tabs: Tab[] = [...(desk && feed ? (['desk'] as const) : []), ...opsTabs(role)];
  const [tab, setTab] = useState<Tab>(tabs[0] ?? 'rules');
  const active = tabs.includes(tab) ? tab : tabs[0];
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 p-3 sm:p-6" data-testid="compliance">
      <header className="mb-4 flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-lg font-bold text-ink">Compliance &amp; Surveillance</h1>
          <p className="text-[12px] text-muted">Circuit-event register, server-side alert rules and the audit trail.</p>
        </div>
        {role && <span data-testid="role-badge" title={ROLE_INFO[role].blurb} className="ml-auto shrink-0 whitespace-nowrap rounded-full border border-accent/50 bg-accent/10 px-3 py-1 text-[11px] font-bold text-accent">Role: {ROLE_INFO[role].label}</span>}
      </header>
      {feed && !desk && <FeedHealthStatus {...feed} cloud={cloud} variant="panel" className="mb-4" />}
      {!cloud || !userId || !role ? (
        <>
          <div data-testid="compliance-unavailable" className="rounded-lg border border-line bg-panel p-4 text-center text-[13px] text-muted">The governance tabs (shared register, alert rules, audit trail, users &amp; roles) and live feed health need a Supabase account — roles and records live in the database. Demo / local accounts get the surveillance lab below.</div>
          <OfflineSurveillance className="mt-4" />
        </>
      ) : (
        <>
          <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label="Compliance sections">
            {tabs.map((t) => <button key={t} role="tab" aria-selected={active === t} data-testid={`tab-${t}`} onClick={() => setTab(t)} className={`whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-semibold ${active === t ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink'}`}>{LABEL[t]}</button>)}
          </nav>
          {active === 'desk' && desk && feed && <SurveillanceWorkspace engine={desk.engine} symbol={desk.symbol} version={desk.version} feed={feed} cloud={cloud} onOpenStock={onOpenStock} instruments={desk.instruments} onSwitchSymbol={desk.onSwitchSymbol} />}
          {active === 'register' && <SurveillanceRegister cloud={cloud} role={role} onOpenStock={onOpenStock} />}
          {active === 'rules' && <><CircuitLogicCard /><AlertRuleManager cloud={cloud} userId={userId} /><AlertDeliveryLog cloud={cloud} /></>}
          {active === 'audit' && <AuditTrail cloud={cloud} canVerify={can(role, 'audit.verify')} canExport={can(role, 'audit.export')} />}
          {active === 'backtest' && <PredictionBacktest defaultSymbols={backtestSymbols} instruments={desk?.instruments} />}
          {active === 'ai' && <AiSignoffs cloud={cloud} />}
          {active === 'users' && <UserAdmin cloud={cloud} selfId={userId} />}
          {!can(role, 'register.view') && <p className="mt-4 text-[11px] text-muted">Your role (Viewer) does not include the surveillance register. Ask an admin for the Analyst role.</p>}
        </>
      )}
    </main>
  );
}
