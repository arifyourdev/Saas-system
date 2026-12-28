import { setTimeout as sleep } from 'node:timers/promises';

import { Inject, Injectable } from '@nestjs/common';
import type { Answer, Place } from '@saas/contracts';

import { CoreDb } from '../../../platform/database/core-db.js';
import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { onlyReaders, readAccessOf, type Reader } from '../../access/index.js';
import { readLiveSessions, RemoteAccessTokens, type LiveSession } from '../../identity/index.js';
import { Gathering } from '../domain/gathering.js';
import { personalRoom, placeOf, roomOf, sessionRoom } from '../domain/rooms.js';
import { Connections, type LiveSocket, type Visitor } from './connections.js';
import { PresenceTracker } from './presence-tracker.js';

const maxPlaces = 50;
const attempts = 3;
const retryMs = 1_000;
const minute = 60_000;

type Refusal = Extract<Answer, { ok: false }>['code'];
interface Asked {
  socket: LiveSocket;
  place: Place;
}

/**
 * Decides who may hear about what: when they connect, when they join, and again whenever that may have changed.
 * Reads the database each time and never the cache of permissions, which can be a moment behind the event.
 */
@Injectable()
export class AccessKeeper {
  readonly #sessions = new Gathering<string, LiveSession | null>(async (_key, ids) => {
    const live = await this.db.anonymous((tx) => readLiveSessions(tx, ids));
    return ids.map((id) => live.get(id) ?? null);
  });
  readonly #joins = new Gathering<Asked, Refusal | null>((orgId, asked) => this.judge(orgId, asked));
  /** Answers being looked up now. A change meanwhile makes them stale. */
  readonly #asking = new Set<{ orgId: string; stale: boolean }>();
  /** Organizations being checked again. True if another change came in since that began. */
  readonly #rechecks = new Map<string, boolean>();
  /** Sessions that ended within the last minute, for connections that were just being opened. */
  readonly #ended = new Set<string>();

  constructor(
    private readonly db: CoreDb,
    private readonly tokens: RemoteAccessTokens,
    private readonly connections: Connections,
    private readonly presence: PresenceTracker,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Null unless the token belongs to a session that still exists. */
  async identify(token: string): Promise<Visitor | null> {
    const owner = await this.tokens.verify(token);
    if (!owner) return null;
    const session = await this.#sessions.ask('all', owner.sessionId);
    return session?.userId === owner.userId ? { ...owner, mfa: session.mfa } : null;
  }

  /** Call once a connection is open. */
  async welcome(socket: LiveSocket): Promise<void> {
    await socket.join(sessionRoom(socket.data.sessionId));
    if (this.#ended.has(socket.data.sessionId)) end(socket);
  }

  async join(socket: LiveSocket, place: Place): Promise<Answer> {
    const { orgId, projectId } = place;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const question = { orgId, stale: false };
      this.#asking.add(question);
      const refusal = await this.#joins
        .ask(orgId, { socket, place })
        .finally(() => this.#asking.delete(question));
      if (refusal) return { ok: false, code: refusal };
      // Someone lost access while we were asking. It may have been them, and they were in no room to be found.
      if (question.stale) continue;
      if (placesOf(socket).length >= maxPlaces) return { ok: false, code: 'limit_reached' };
      await socket.join(roomOf(place));
      if (projectId === null) await socket.join(personalRoom(orgId, socket.data.userId));
      return { ok: true };
    }
    return { ok: false, code: 'unavailable' };
  }

  async leave(socket: LiveSocket, place: Place): Promise<void> {
    const { orgId, projectId } = place;
    await socket.leave(roomOf(place));
    if (projectId === null) await socket.leave(personalRoom(orgId, socket.data.userId));
    const { look } = socket.data;
    if (look?.orgId === orgId && look.projectId === projectId) await this.presence.look(socket, null);
  }

  endSessions(sessionIds: readonly string[]): void {
    for (const id of sessionIds) {
      this.#ended.add(id);
      setTimeout(() => this.#ended.delete(id), minute).unref();
      this.connections.in(sessionRoom(id)).forEach(end);
    }
  }

  /** Checks everyone who joined something in this organization. Changes that come close together share a check. */
  async recheck(orgId: string): Promise<void> {
    for (const question of this.#asking) if (question.orgId === orgId) question.stale = true;
    if (this.#rechecks.has(orgId)) {
      this.#rechecks.set(orgId, true);
      return;
    }
    try {
      do {
        this.#rechecks.set(orgId, false);
        await this.removeWithoutAccess(orgId);
      } while (this.#rechecks.get(orgId));
    } finally {
      this.#rechecks.delete(orgId);
    }
  }

  /** Looks at every session and room again. Finds sessions that expired, and whatever an event did not tell us. */
  async recheckAll(): Promise<void> {
    const sockets = this.connections.all();
    if (sockets.length === 0) return;
    const ids = [...new Set(sockets.map((socket) => socket.data.sessionId))];
    const sessions = await this.db.anonymous((tx) => readLiveSessions(tx, ids));
    for (const socket of sockets) {
      const session = sessions.get(socket.data.sessionId);
      if (session) socket.data.mfa = session.mfa;
      else end(socket);
    }
    // One after the other: this is a safety net and must not compete with people for the database.
    const organizations = new Set(this.connections.places().map(({ place }) => place.orgId));
    for (const orgId of organizations) await this.recheck(orgId);
  }

  private async removeWithoutAccess(orgId: string): Promise<void> {
    const here = this.connections
      .places()
      .filter(({ place }) => place.orgId === orgId)
      .flatMap(({ room, place }) => this.connections.in(room).map((socket) => ({ socket, place })));
    if (here.length === 0) return;
    for (let attempt = 1; ; attempt++) {
      try {
        const refusals = await this.judge(orgId, here);
        for (const [index, { socket, place }] of here.entries()) {
          if (!refusals[index]) continue;
          await this.leave(socket, place);
          socket.emit('left', place);
        }
        return;
      } catch (err) {
        if (attempt < attempts) {
          await sleep(retryMs);
          continue;
        }
        this.logger.error({ err, orgId }, 'could not check access again, closing the connections');
        // Better than telling someone about a place they may have lost. Browsers connect and ask again by themselves.
        for (const { socket } of here) socket.conn.close();
        return;
      }
    }
  }

  /** For each one why they may not hear about a place, or null if they may. */
  private async judge(orgId: string, asked: readonly Asked[]): Promise<(Refusal | null)[]> {
    const users = [...new Set(asked.map(({ socket }) => socket.data.userId))];
    const [members, readers] = await this.db.tenant({ orgId, userId: null }, async (tx) => [
      await readAccessOf(tx, orgId, users),
      await onlyReaders(
        tx,
        orgId,
        asked.flatMap(({ socket, place: { projectId } }) =>
          projectId === null ? [] : { projectId, userId: socket.data.userId },
        ),
      ),
    ]);
    const canOpen = new Set(readers.map(pair));
    return asked.map(({ socket: { data }, place: { projectId } }) => {
      const access = members.get(data.userId);
      // The same answers as from the REST API: what you cannot see does not exist.
      if (!access) return 'not_found';
      if (access.requiresMfa && !data.mfa) return 'mfa_required';
      if (!access.permissions.has('org.read')) return 'forbidden';
      if (projectId !== null && !canOpen.has(pair({ projectId, userId: data.userId }))) return 'not_found';
      return null;
    });
  }
}

const pair = ({ projectId, userId }: Reader): string => `${projectId}/${userId}`;

export const placesOf = (socket: LiveSocket): Place[] =>
  [...socket.rooms].flatMap((room) => placeOf(room) ?? []);

/** Unlike a lost connection, this one is not opened again by itself. */
function end(socket: LiveSocket): void {
  socket.emit('ended');
  socket.disconnect(true);
}
