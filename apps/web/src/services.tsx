'use client';

import type { Place } from '@saas/contracts';
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query';
import { createContext, use, useState, useSyncExternalStore, type ReactNode } from 'react';
import { io } from 'socket.io-client';

import { createApi, type Api } from '@/api/client';
import { keys } from '@/api/keys';
import { ApiError, NoAnswer } from '@/api/problem';
import { withLimit } from '@/api/with-limit';
import type { PublicConfig } from '@/lib/config';
import { forgetDrafts } from '@/lib/drafts';
import { Gatherer } from '@/live/gatherer';
import { KnownVersions } from '@/live/known-versions';
import { Live, socketOptions } from '@/live/live';
import { staleAfter } from '@/live/stale';
import { createLiveStatus, type LiveStatusStore } from '@/live/status';
import { IdentityCheck } from '@/session/identity-check';
import { Session, type SessionState } from '@/session/session';
import { createToasts, type Toasts } from '@/ui/toasts';

export interface Services {
  config: PublicConfig;
  session: Session;
  api: Api;
  queryClient: QueryClient;
  live: Live;
  liveStatus: LiveStatusStore;
  knownVersions: KnownVersions;
  identityCheck: IdentityCheck;
  toasts: Toasts;
}

/** The one place that connects the parts. Each part gets what it needs, so it can be tested alone. */
function createServices(config: PublicConfig): Services {
  const inBrowser = typeof window !== 'undefined';
  // The API answers within 20 seconds, if only to say that it cannot.
  const ask = withLimit((input, init) => fetch(input, init), 30_000);
  const session = new Session({
    apiUrl: config.apiUrl,
    fetch: ask,
    channel: inBrowser ? new BroadcastChannel('session') : null,
  });
  const identityCheck = new IdentityCheck();
  const api = createApi({
    apiUrl: config.apiUrl,
    fetch: ask,
    session,
    confirmIdentity: identityCheck.request,
  });
  const queryClient = createQueryClient();
  const liveStatus = createLiveStatus();
  const knownVersions = new KnownVersions();

  const forget = (stale: QueryKey[]) => {
    for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
  };
  const gatherer = new Gatherer(forget);
  const live = new Live({
    connect: (auth) => io(config.realtimeUrl, { ...socketOptions, auth }),
    session,
    events: {
      hints: (hints) => {
        gatherer.add(hints.filter((hint) => !knownVersions.covers(hint)).flatMap(staleAfter));
      },
      missed: (place) => {
        gatherer.add(everythingAbout(place));
      },
      left: (place) => {
        // Reading it again gives a refusal, which the page explains.
        gatherer.add(everythingAbout(place));
      },
      presence: (presence) => {
        liveStatus.setState((state) => ({ presence: { ...state.presence, [presence.projectId]: presence } }));
      },
      connected: (connected) => {
        liveStatus.setState(connected ? { connected } : { connected, presence: {} });
      },
    },
  });

  if (inBrowser) {
    window.addEventListener('online', () => {
      live.networkBack();
    });
  }

  let userId: string | null = null;
  session.subscribe(() => {
    const state = session.state();
    const next = state.status === 'signed_in' ? state.userId : null;
    if (next === userId) return;
    // Nothing of one person may stay behind for the next one.
    if (userId !== null) {
      queryClient.clear();
      gatherer.stop();
      live.close();
      forgetDrafts();
    }
    userId = next;
  });

  return {
    config,
    session,
    api,
    queryClient,
    live,
    liveStatus,
    knownVersions,
    identityCheck,
    toasts: createToasts(),
  };
}

function everythingAbout(place: Place | null): QueryKey[] {
  if (!place) return [['org'], keys.organizations];
  const org = keys.org(place.orgId);
  return place.projectId
    ? [org.project(place.projectId).all, org.tasks, org.anyTask]
    : [org.all, keys.organizations];
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Live updates say when something changed. This is for the time without a connection.
        staleTime: 30_000,
        // Otherwise a request without a connection waits in silence, and the page seems to be stuck.
        networkMode: 'always',
        refetchOnReconnect: true,
        retry: (failures, error) => {
          if (error instanceof NoAnswer) return failures < 3;
          if (!(error instanceof ApiError)) return false;
          return failures < 2 && (error.problem.status >= 500 || error.code === 'rate_limited');
        },
        retryDelay: (failures, error) => {
          const asked = error instanceof ApiError ? error.retryAfterSeconds : null;
          // Not everyone at the same moment.
          return (
            (asked === null ? Math.min(1_000 * 2 ** failures, 15_000) : asked * 1_000) + Math.random() * 500
          );
        },
      },
      mutations: { retry: false, networkMode: 'always' },
    },
  });
}

let inThisTab: Services | undefined;

/**
 * One for the whole tab. React may begin a page again before it is complete and forgets what it made until then, but a
 * forgotten copy would go on listening to the other tabs. On the server each request has its own, because two requests
 * may belong to two people.
 */
function servicesFor(config: PublicConfig): Services {
  if (typeof window === 'undefined') return createServices(config);
  return (inThisTab ??= createServices(config));
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({ config, children }: { config: PublicConfig; children: ReactNode }) {
  const [services] = useState(() => servicesFor(config));
  return (
    <ServicesContext value={services}>
      <QueryClientProvider client={services.queryClient}>{children}</QueryClientProvider>
    </ServicesContext>
  );
}

export function useServices(): Services {
  const services = use(ServicesContext);
  if (!services) throw new Error('Used outside of ServicesProvider');
  return services;
}

export const useApi = (): Api => useServices().api;

const unknown: SessionState = { status: 'unknown' };
export function useSession(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(session.subscribe, session.state, () => unknown);
}
