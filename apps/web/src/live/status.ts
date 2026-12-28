import type { Presence } from '@saas/contracts';
import { createStore, type StoreApi } from 'zustand/vanilla';

export interface LiveStatus {
  connected: boolean;
  /** For each project that is on the screen. */
  presence: Record<string, Presence>;
}
export type LiveStatusStore = StoreApi<LiveStatus>;

export const createLiveStatus = (): LiveStatusStore =>
  createStore<LiveStatus>(() => ({ connected: false, presence: {} }));
