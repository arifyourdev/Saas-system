import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { z } from 'zod';

import type { DomainEvent } from '../../../platform/events/event.js';
import { liveChannel, liveMessageSchema } from '../../../platform/events/live-feed.js';
import { LiveSubscriber } from '../../../platform/events/live-subscriber.js';
import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { accessEvents, sessionsRevoked, toHints } from '../domain/hints.js';
import { AccessKeeper } from './access-keeper.js';
import { Connections } from './connections.js';
import { HintSender } from './hint-sender.js';
import { presenceChannel, PresenceTracker } from './presence-tracker.js';

const recheckMs = 5 * 60_000;
/** Everyone reads again after a gap, so give them longer than after a change in one project. */
const spreadMs = 10_000;
const revokedSchema = z.object({ sessionIds: z.array(z.uuid()) });

/** Turns events from the worker into messages to the browsers connected here. */
@Injectable()
export class LiveUpdates implements OnApplicationBootstrap, OnModuleDestroy {
  #recheck: NodeJS.Timeout | undefined;

  constructor(
    private readonly subscriber: LiveSubscriber,
    private readonly connections: Connections,
    private readonly keeper: AccessKeeper,
    private readonly hints: HintSender,
    private readonly presence: PresenceTracker,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    this.subscriber.listen(
      {
        [liveChannel]: (text) => {
          this.receive(text);
        },
        [presenceChannel]: (room) => {
          this.presence.announced(room);
        },
      },
      () => {
        this.catchUp();
      },
    );
    this.#recheck = setInterval(() => {
      this.recheckAll();
    }, recheckMs);
  }

  onModuleDestroy(): void {
    clearInterval(this.#recheck);
  }

  private receive(text: string): void {
    let message: z.infer<typeof liveMessageSchema>;
    try {
      message = liveMessageSchema.parse(JSON.parse(text));
    } catch (err) {
      // From a newer or older worker. What it said is lost to us, so it counts as a gap.
      this.logger.error({ err }, 'could not read a message with live updates');
      this.catchUp();
      return;
    }
    if (message.gap) this.catchUp();
    message.events.forEach((event) => {
      this.handle(event);
    });
  }

  private handle(event: DomainEvent): void {
    if (event.type === sessionsRevoked) {
      this.keeper.endSessions(revokedSchema.safeParse(event.payload).data?.sessionIds ?? []);
      return;
    }
    // Not awaited: during these few milliseconds someone may still get a hint, which holds nothing but IDs.
    if (event.orgId && accessEvents.includes(event.type)) void this.keeper.recheck(event.orgId);
    for (const hint of toHints(event)) this.hints.add(hint, event.occurredAt);
  }

  /** Events were missed. Among them may have been one that took access away. */
  private catchUp(): void {
    for (const socket of this.connections.all()) {
      socket.emit('resync', { place: null, withinMs: spreadMs });
    }
    this.recheckAll();
  }

  private recheckAll(): void {
    this.keeper.recheckAll().catch((err: unknown) => {
      this.logger.error({ err }, 'could not check open connections, trying again in five minutes');
    });
  }
}
