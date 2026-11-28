'use client';

import { createContext, useContext } from 'react';
import type { OfflineInfo } from '@/lib/offlineDemo';

/** Offline / demo-data state of the terminal (hooks/useMarket.ts). null = a market source is answering. Read by DataBadge and PriceChart. */
const Ctx = createContext<OfflineInfo | null>(null);
export const OfflineProvider = Ctx.Provider;
export const useOffline = (): OfflineInfo | null => useContext(Ctx);
