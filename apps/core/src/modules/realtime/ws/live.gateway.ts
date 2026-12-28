import { setTimeout as sleep } from 'node:timers/promises';

import { Inject, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
} from '@nestjs/websockets';
import { metrics } from '@opentelemetry/api';
import {
  handshakeSchema,
  lookSchema,
  placeSchema,
  type Answer,
  type ConnectionProblem,
} from '@saas/contracts';
import type { z } from 'zod';

import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { AccessKeeper } from '../application/access-keeper.js';
import { Connections, type LiveServer, type LiveSocket } from '../application/connections.js';
import { PresenceTracker } from '../application/presence-tracker.js';
import { roomOf } from '../domain/rooms.js';

/** For one person in one process: enough for many tabs and devices, too few to exhaust anything. */
const maxConnections = 20;
/** Enough to join every place again after a lost connection. */
const maxMessages = 100;
const messageWindowMs = 10_000;

/** What browsers can ask for. Everything else goes through the REST API. */
@WebSocketGateway()
export class LiveGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  readonly #open = new Map<string, number>();
  #closing = false;

  constructor(
    private readonly connections: Connections,
    private readonly keeper: AccessKeeper,
    private readonly presence: PresenceTracker,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    metrics
      .getMeter('saas')
      .createObservableGauge('realtime.connections', { description: 'Open WebSocket connections' })
      .addCallback((result) => {
        result.observe(this.connections.all().length);
      });
  }

  afterInit(io: LiveServer): void {
    this.connections.attach(io);
    io.use((socket, next) => {
      this.admit(socket).then(
        (code) => {
          next(code ? problem(code) : undefined);
        },
        (err: unknown) => {
          // Not an answer about them. A connection that just drops is opened again by itself, a refused one is not.
          if (!this.#closing) this.logger.error({ err }, 'could not check a new connection');
          socket.conn.close();
        },
      );
    });
  }

  private async admit(socket: LiveSocket): Promise<ConnectionProblem['code'] | null> {
    if (this.#closing) throw new Error('shutting down');
    const handshake = handshakeSchema.safeParse(socket.handshake.auth);
    if (!handshake.success) return 'unauthenticated';
    const visitor = await this.keeper.identify(handshake.data.token);
    if (!visitor) return 'unauthenticated';
    const { userId } = visitor;
    const open = this.#open.get(userId) ?? 0;
    if (open >= maxConnections) return 'limit_reached';
    if (socket.conn.readyState !== 'open') throw new Error('gone before it was accepted');
    this.#open.set(userId, open + 1);
    // Of the connection below, which always ends, and not of the socket, which may never be opened.
    socket.conn.once('close', () => {
      const left = (this.#open.get(userId) ?? 1) - 1;
      if (left > 0) this.#open.set(userId, left);
      else this.#open.delete(userId);
    });
    Object.assign(socket.data, { ...visitor, look: null, turn: Promise.resolve() });
    return null;
  }

  async handleConnection(socket: LiveSocket): Promise<void> {
    let [count, windowEnds] = [0, 0];
    socket.use((_message, next) => {
      const now = Date.now();
      if (now > windowEnds) [count, windowEnds] = [0, now + messageWindowMs];
      if (++count <= maxMessages) next();
      else {
        this.logger.warn({ userId: socket.data.userId }, 'too many messages, closing the connection');
        socket.disconnect(true);
      }
    });
    await this.keeper.welcome(socket);
  }

  async handleDisconnect(socket: LiveSocket): Promise<void> {
    await this.presence.look(socket, null);
  }

  @SubscribeMessage('join')
  join(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): Promise<Answer> {
    return this.inTurn(socket, placeSchema, body, async (place) => {
      const answer = await this.keeper.join(socket, place);
      if (answer.ok && place.projectId !== null) await this.presence.show(socket, place);
      return answer;
    });
  }

  @SubscribeMessage('leave')
  leave(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): Promise<Answer> {
    return this.inTurn(socket, placeSchema, body, async (place) => {
      await this.keeper.leave(socket, place);
      return { ok: true };
    });
  }

  @SubscribeMessage('look')
  look(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): Promise<Answer> {
    return this.inTurn(socket, lookSchema, body, async (look) => {
      // Being in the room is the proof that they may open the project.
      if (look && !socket.rooms.has(roomOf(look))) return { ok: false, code: 'not_found' };
      await this.presence.look(socket, look);
      return { ok: true };
    });
  }

  private async inTurn<S extends z.ZodType>(
    socket: LiveSocket,
    schema: S,
    body: unknown,
    work: (input: z.output<S>) => Promise<Answer>,
  ): Promise<Answer> {
    const input = schema.safeParse(body);
    if (!input.success) return { ok: false, code: 'validation_failed' };
    const answer = socket.data.turn.then(async (): Promise<Answer> => {
      try {
        return await work(input.data);
      } catch (err) {
        this.logger.error({ err }, 'live request failed');
        return { ok: false, code: 'unavailable' };
      }
    });
    socket.data.turn = answer;
    return await answer;
  }

  /**
   * Closes connections in portions, so that thousands of browsers do not all come to the other instances in the
   * same second.
   */
  async onModuleDestroy(): Promise<void> {
    this.#closing = true;
    const sockets = this.connections.all();
    const portion = Math.max(50, Math.ceil(sockets.length / 20));
    for (let start = 0; start < sockets.length; start += portion) {
      if (start > 0) await sleep(250);
      for (const socket of sockets.slice(start, start + portion)) socket.conn.close();
    }
  }
}

const problem = (code: ConnectionProblem['code']): Error & { data: ConnectionProblem } =>
  Object.assign(new Error(code), { data: { code } });
