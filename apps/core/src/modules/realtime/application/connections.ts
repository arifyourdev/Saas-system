import { Injectable } from '@nestjs/common';
import type { ClientEvents, Look, Place, ServerEvents } from '@saas/contracts';
import type { DefaultEventsMap, Server, Socket } from 'socket.io';

import { placeOf } from '../domain/rooms.js';

export interface Visitor {
  userId: string;
  sessionId: string;
  /** Whether the session passed a second factor. */
  mfa: boolean;
}

export interface SocketData extends Visitor {
  look: Look;
  /** Requests of one connection take turns, so "join" then "look" works without waiting for the first answer. */
  turn: Promise<unknown>;
}

export type LiveServer = Server<ClientEvents, ServerEvents, DefaultEventsMap, SocketData>;
export type LiveSocket = Socket<ClientEvents, ServerEvents, DefaultEventsMap, SocketData>;

/** The open connections of this process. Others have their own, and hear about events by themselves. */
@Injectable()
export class Connections {
  #io: LiveServer | undefined;

  attach(io: LiveServer): void {
    this.#io = io;
  }

  all(): LiveSocket[] {
    return [...(this.#io?.sockets.sockets.values() ?? [])];
  }

  in(room: string): LiveSocket[] {
    const found = [...(this.#io?.sockets.adapter.rooms.get(room) ?? [])];
    return found.flatMap((id) => this.#io?.sockets.sockets.get(id) ?? []);
  }

  /** Every organization and project that somebody here has joined. */
  places(): { room: string; place: Place }[] {
    const rooms = [...(this.#io?.sockets.adapter.rooms.keys() ?? [])];
    return rooms.flatMap((room) => {
      const place = placeOf(room);
      return place ? [{ room, place }] : [];
    });
  }

  /** Sends to everyone in a room. */
  to(room: string): Pick<LiveServer, 'emit'> {
    if (!this.#io) throw new Error('The WebSocket server has not started');
    return this.#io.to(room);
  }
}
