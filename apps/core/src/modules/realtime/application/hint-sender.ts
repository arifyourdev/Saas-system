import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import type { Hint } from '@saas/contracts';

import { mergeHints, type Addressed } from '../domain/hints.js';
import { placeOf } from '../domain/rooms.js';
import { Connections } from './connections.js';

const gatherMs = 100;
const maxHints = 100;
/** After a large change in one project, its readers spread their requests over this time. */
const spreadMs = 2_000;

/**
 * Collects hints for a tenth of a second and sends each room one message. Moving a card three times then costs
 * one message, and an import of a thousand tasks a single "read again".
 */
@Injectable()
export class HintSender implements OnApplicationShutdown {
  readonly #waiting = new Map<string, { hints: Map<string, Hint>; since: number }>();
  #timer: NodeJS.Timeout | undefined;
  readonly #sent = metrics.getMeter('saas').createCounter('realtime.messages', {
    description: 'Messages with hints, counted once for each room',
  });
  readonly #delay = metrics.getMeter('saas').createHistogram('realtime.delay', {
    description: 'Time between a change and the message about it leaving this process',
    unit: 's',
  });

  constructor(private readonly connections: Connections) {}

  add({ room, hint }: Addressed, occurredAt: string): void {
    if (this.connections.in(room).length === 0) return;
    const waiting = this.#waiting.get(room) ?? { hints: new Map<string, Hint>(), since: Infinity };
    this.#waiting.set(room, waiting);
    waiting.since = Math.min(waiting.since, Date.parse(occurredAt));
    const key = `${hint.type}/${hint.id}`;
    const earlier = waiting.hints.get(key);
    // One too many is kept, as the sign that there were too many.
    if (earlier) waiting.hints.set(key, mergeHints(earlier, hint));
    else if (waiting.hints.size <= maxHints) waiting.hints.set(key, hint);
    this.#timer ??= setTimeout(() => {
      this.send();
    }, gatherMs);
  }

  private send(): void {
    this.#timer = undefined;
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const [room, { hints, since }] of waiting) {
      if (hints.size <= maxHints) this.connections.to(room).emit('hints', [...hints.values()]);
      else this.connections.to(room).emit('resync', { place: placeOf(room), withinMs: spreadMs });
      this.#sent.add(1);
      this.#delay.record((Date.now() - since) / 1000);
    }
  }

  onApplicationShutdown(): void {
    clearTimeout(this.#timer);
  }
}
