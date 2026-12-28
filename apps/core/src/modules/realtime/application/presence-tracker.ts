import type { OnApplicationShutdown } from '@nestjs/common';
import type { Look, Place, Presence } from '@saas/contracts';
import type { Redis } from 'ioredis';

import type { Logger } from '../../../platform/logging/logger.js';
import { roomOf } from '../domain/rooms.js';
import type { Connections, LiveSocket } from './connections.js';

/** Carries the names of project rooms in which somebody came, went or opened something else. */
export const presenceChannel = 'live:presence';

const lifetimeMs = 30_000;
const renewMs = 10_000;
const gatherMs = 500;
const shown = 100;

/**
 * Who has which project or task open. For each project Redis holds a sorted set with one entry per connection,
 * whose score is the time it expires. The entries of a process that died disappear by themselves.
 *
 * Nothing depends on this. When Redis is away the lists stand still, and are complete again with the next renewal.
 */
export class PresenceTracker implements OnApplicationShutdown {
  /** The list last sent to each room, to send only what is new. */
  readonly #sent = new Map<string, string>();
  readonly #changed = new Set<string>();
  #gather: NodeJS.Timeout | undefined;
  readonly #renewal: NodeJS.Timeout;

  constructor(
    private readonly redis: Redis,
    private readonly connections: Connections,
    private readonly logger: Logger,
  ) {
    this.#renewal = setInterval(() => void this.renew(), renewMs);
  }

  /** Records what someone has open now, in place of what they had open before. */
  async look(socket: LiveSocket, look: Look): Promise<void> {
    const before = socket.data.look;
    socket.data.look = look;
    if (!before && !look) return;
    const commands = this.redis.multi();
    if (before) commands.zrem(keyOf(before), entry(socket, before)).publish(presenceChannel, roomOf(before));
    if (look) {
      commands
        .zadd(keyOf(look), Date.now() + lifetimeMs, entry(socket, look))
        .pexpire(keyOf(look), 2 * lifetimeMs)
        .publish(presenceChannel, roomOf(look));
    }
    await commands.exec().catch(this.ignore);
  }

  /** Gives someone who just joined a project the list as it is. */
  async show(socket: LiveSocket, place: Place): Promise<void> {
    const [list] = await this.read([place]).catch(() => []);
    if (list) socket.emit('presence', list);
  }

  /** Someone in this room changed, here or in another process. */
  announced(room: string): void {
    if (this.connections.in(room).length === 0) return;
    this.#changed.add(room);
    this.#gather ??= setTimeout(() => {
      this.#gather = undefined;
      const rooms = new Set(this.#changed);
      this.#changed.clear();
      void this.send((candidate) => rooms.has(candidate));
    }, gatherMs);
  }

  /** Keeps the entries of our own connections alive, and notices those of others that expired. */
  private async renew(): Promise<void> {
    const commands = this.redis.pipeline();
    for (const socket of this.connections.all()) {
      const { look } = socket.data;
      if (!look) continue;
      commands
        .zadd(keyOf(look), Date.now() + lifetimeMs, entry(socket, look))
        .pexpire(keyOf(look), 2 * lifetimeMs);
    }
    await commands.exec().catch(this.ignore);
    await this.send(() => true);
  }

  private async send(wanted: (room: string) => boolean): Promise<void> {
    const places = this.connections.places().filter(({ place }) => place.projectId !== null);
    const open = new Set(places.map(({ room }) => room));
    for (const room of this.#sent.keys()) if (!open.has(room)) this.#sent.delete(room);

    const rooms = places.filter(({ room }) => wanted(room));
    const lists = await this.read(rooms.map(({ place }) => place)).catch(this.ignore);
    lists?.forEach((list, index) => {
      const room = rooms[index]?.room ?? '';
      const text = JSON.stringify(list);
      if (this.#sent.get(room) === text) return;
      this.#sent.set(room, text);
      this.connections.to(room).emit('presence', list);
    });
  }

  private async read(places: readonly Place[]): Promise<Presence[]> {
    if (places.length === 0) return [];
    const now = Date.now();
    const commands = this.redis.pipeline();
    for (const place of places) {
      commands.zremrangebyscore(keyOf(place), '-inf', now).zrangebyscore(keyOf(place), now, '+inf');
    }
    const results = (await commands.exec()) ?? [];
    return places.map(({ projectId }, index) => {
      const [error, entries] = results[index * 2 + 1] ?? [];
      if (error) throw error;
      // The same person looking at the same task in two tabs is one entry.
      const found = new Set((entries as string[]).map((text) => text.slice(0, text.lastIndexOf('/'))));
      const people = [...found].sort().map((text) => {
        const [userId = '', taskId] = text.split('/');
        return { userId, taskId: taskId ?? null };
      });
      return { projectId: projectId ?? '', people: people.slice(0, shown), total: people.length };
    });
  }

  private readonly ignore = (err: unknown): undefined => {
    this.logger.debug({ err }, 'presence unavailable');
  };

  onApplicationShutdown(): void {
    clearInterval(this.#renewal);
    clearTimeout(this.#gather);
    this.redis.disconnect();
  }
}

const keyOf = (place: Place): string => `presence:${roomOf(place)}`;
/** `<user>/<task>/<connection>`, or without the task. */
const entry = ({ id, data }: LiveSocket, { taskId }: NonNullable<Look>): string =>
  [data.userId, ...(taskId ? [taskId] : []), id].join('/');
