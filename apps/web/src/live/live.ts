import {
  connectionProblemSchema,
  realtimePath,
  type Answer,
  type ClientEvents,
  type Hint,
  type Look,
  type Place,
  type Presence,
  type Resync,
  type ServerEvents,
} from '@saas/contracts';
import type { Socket } from 'socket.io-client';

import type { Session } from '@/session/session';

type LiveSocket = Socket<ServerEvents, ClientEvents>;

export interface LiveEvents {
  hints: (hints: Hint[]) => void;
  /** Something may have been missed: in one place, or everywhere. */
  missed: (place: Place | null) => void;
  /** Access to this place ended. */
  left: (place: Place) => void;
  presence: (presence: Presence) => void;
  connected: (connected: boolean) => void;
}

interface Dependencies {
  connect: (auth: (send: (data: { token: string }) => void) => void) => LiveSocket;
  session: Pick<Session, 'token' | 'renew' | 'ended'>;
  events: LiveEvents;
  random?: () => number;
  /** Whether someone can see this tab. */
  visible?: () => boolean;
}

const retryMs = 1_000;
/** After a refusal that will not go away by itself, such as too many open tabs. */
const longRetryMs = 60_000;
const readWithoutMs = 60_000;

/**
 * One connection for this tab. Says which places are on the screen, and passes on what the server says about them. It
 * keeps the list of places itself, because the server forgets them when a connection drops.
 */
export class Live {
  readonly #places = new Map<string, { place: Place; users: number }>();
  #socket: LiveSocket | null = null;
  #look: Look = null;
  #wasConnected = false;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: Dependencies) {}

  /** Call the result when the place is no longer on the screen. */
  enter(place: Place): () => void {
    const key = placeKey(place);
    const entry = this.#places.get(key);
    if (entry) entry.users += 1;
    else {
      this.#places.set(key, { place, users: 1 });
      if (this.#socket?.connected) this.#join(place);
      else this.#open();
    }
    let inside = true;
    return () => {
      if (!inside) return;
      inside = false;
      const current = this.#places.get(key);
      if (!current || --current.users > 0) return;
      this.#places.delete(key);
      if (this.#socket?.connected) this.#socket.emit('leave', place, () => undefined);
      if (this.#places.size === 0) this.close();
    };
  }

  /** Tells the others in the project what this person has open. */
  look(look: Look): void {
    this.#look = look;
    if (this.#socket?.connected) this.#socket.emit('look', look, () => undefined);
  }

  /** Opens the connection again with a new token, after something about the session changed. */
  restart(): void {
    if (!this.#socket) return;
    this.#socket.disconnect().connect();
  }

  /** An attempt made without a network can hang for 20 seconds. Once the network is back, a new one works at once. */
  networkBack(): void {
    if (!this.#socket?.connected) this.restart();
  }

  close(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    this.#socket?.removeAllListeners();
    this.#socket?.disconnect();
    this.#socket = null;
    this.#wasConnected = false;
    this.deps.events.connected(false);
  }

  #open(): void {
    if (this.#socket) return;
    const { events, session, random = Math.random } = this.deps;
    // A function, so that a connection opened again hours later brings a token that is still good.
    const socket = this.deps.connect((send) => {
      session.token().then(
        (token) => {
          send({ token: token ?? '' });
        },
        () => {
          send({ token: '' });
        },
      );
    });
    this.#socket = socket;
    socket.on('connect', () => {
      events.connected(true);
      for (const { place } of this.#places.values()) this.#join(place);
      // Nobody told this tab what happened while the connection was gone.
      if (this.#wasConnected) events.missed(null);
      this.#wasConnected = true;
    });
    socket.on('disconnect', (reason) => {
      events.connected(false);
      // Socket.IO opens a lost connection again by itself, but not one that the server closed.
      if (reason === 'io server disconnect') this.#later(retryMs * (1 + random()), () => socket.connect());
    });
    socket.on('connect_error', (error) => {
      events.connected(false);
      const problem = connectionProblemSchema.safeParse((error as { data?: unknown }).data);
      if (!problem.success) return; // No connection at all. Socket.IO keeps trying.
      if (problem.data.code !== 'unauthenticated') {
        this.#later(longRetryMs, () => socket.connect());
        return;
      }
      session.renew().then(
        (token) => {
          if (token) this.#later(retryMs, () => socket.connect());
        },
        () => {
          this.#later(retryMs * 5, () => socket.connect());
        },
      );
    });
    socket.on('hints', events.hints);
    socket.on('presence', events.presence);
    socket.on('resync', ({ place, withinMs }: Resync) => {
      // Everyone hears this in the same moment. If all asked at once, the server would fall over right away again.
      this.#later(random() * withinMs, () => {
        events.missed(place);
      });
    });
    socket.on('left', (place) => {
      this.#places.delete(placeKey(place));
      events.left(place);
    });
    socket.on('ended', () => {
      session.ended();
    });
    socket.connect();
    this.#readWithout();
  }

  /**
   * Some networks block WebSockets. Then nobody says what changed, so what is on the screen is read again now and then.
   */
  #readWithout(): void {
    const {
      events,
      random = Math.random,
      visible = () => document.visibilityState === 'visible',
    } = this.deps;
    this.#later(readWithoutMs * (1 + random() / 2), () => {
      if (!this.#socket?.connected && visible()) events.missed(null);
      this.#readWithout();
    });
  }

  #join(place: Place): void {
    this.#socket?.emit('join', place, (answer: Answer) => {
      if (answer.ok) {
        if (this.#look && place.projectId === this.#look.projectId) this.look(this.#look);
        return;
      }
      // Any other refusal also reaches the page through the API, which explains it.
      if (answer.code !== 'unavailable') return;
      this.#later(retryMs, () => {
        if (this.#places.has(placeKey(place)) && this.#socket?.connected) this.#join(place);
      });
    });
  }

  #later(ms: number, work: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      work();
    }, ms);
    this.#timers.add(timer);
  }
}

/** Where to connect. Only WebSockets: the slower fallback would need sticky sessions at the load balancer. */
export const socketOptions = { path: realtimePath, transports: ['websocket'], autoConnect: false };

const placeKey = ({ orgId, projectId }: Place): string => `${orgId}/${projectId ?? ''}`;
