import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { sql, type RawBuilder } from 'kysely';

import type { SystemDb } from '../database/system-db.js';
import type { OutboxRelay } from '../events/outbox-relay.js';
import type { Logger } from '../logging/logger.js';
import { closeWorker } from '../queue/redis.js';

export interface Task {
  /** Cron, in UTC. */
  schedule: string;
  /** Returns how many things it changed. Must be safe to run twice. */
  run: () => Promise<number>;
}

/** A task that a module adds to the schedule. */
export interface MaintenanceTask extends Task {
  readonly name: string;
}

const purgeBatch = 1_000;

/** Scheduled upkeep. The schedule lives in Redis, so each run happens once however many workers there are. */
export class Maintenance implements OnApplicationBootstrap, OnModuleDestroy {
  readonly tasks: Record<string, Task>;
  #queue: Queue | undefined;
  #worker: Worker | undefined;

  constructor(
    private readonly db: SystemDb,
    relay: OutboxRelay,
    private readonly redis: Redis,
    private readonly logger: Logger,
    { hasAssistant = false, extra = [] }: { hasAssistant?: boolean; extra?: readonly MaintenanceTask[] } = {},
  ) {
    this.tasks = {
      'republish-unprocessed-events': {
        schedule: '* * * * *',
        run: () => relay.republishUnprocessed('15 minutes'),
      },
      // Finds what had waited for longer when Redis lost it. Every minute would keep the database busy.
      'republish-events-of-a-day': { schedule: '15 * * * *', run: () => relay.republishUnprocessed('1 day') },
      'create-partitions': { schedule: '10 1 * * *', run: () => this.createPartitions() },
      'delete-old-events': { schedule: '20 * * * *', run: () => this.deleteOldEvents() },
      'delete-files': { schedule: '40 * * * *', run: () => this.call(sql`app.request_file_deletions()`) },
      'compare-billing': { schedule: '25 * * * *', run: () => this.call(sql`app.request_billing_checks()`) },
      'remind-of-due-tasks': {
        schedule: '5 * * * *',
        run: () => this.call(sql`app.request_due_reminders()`),
      },
      'expire-ai-proposals': { schedule: '35 * * * *', run: () => this.call(sql`app.expire_ai_proposals()`) },
      // Without an assistant nobody would do what these ask for.
      ...(hasAssistant && {
        'index-for-ai': { schedule: '*/5 * * * *', run: () => this.call(sql`app.request_ai_indexing()`) },
        'check-ai-runs': { schedule: '*/5 * * * *', run: () => this.call(sql`app.request_ai_checks()`) },
      }),
      'purge-soft-deleted': { schedule: '30 2 * * *', run: () => this.purgeSoftDeleted() },
      'purge-closed-organizations': { schedule: '50 2 * * *', run: () => this.purgeClosedOrganizations() },
      'apply-retention': { schedule: '10 3 * * *', run: () => this.applyRetention() },
      ...Object.fromEntries(
        extra.map((task) => [task.name, { schedule: task.schedule, run: () => task.run() }]),
      ),
    };
  }

  onApplicationBootstrap(): void {
    // Not awaited: with Redis down, the process must still start and report that it is not ready.
    this.start().catch((err: unknown) => {
      this.logger.error({ err }, 'could not set up maintenance schedules');
    });
  }

  private async start(): Promise<void> {
    const queue = new Queue('maintenance', { connection: this.redis });
    this.#queue = queue;
    queue.on('error', () => undefined); // logged by the connection
    this.#worker = new Worker('maintenance', (job) => this.run(job.name), { connection: this.redis });
    this.#worker.on('error', (err) => {
      this.logger.warn({ err }, 'maintenance worker error');
    });
    this.#worker.on('failed', (job, err) => {
      this.logger.error({ err, task: job?.name }, 'maintenance task failed');
    });
    for (const [name, task] of Object.entries(this.tasks)) {
      await queue.upsertJobScheduler(
        name,
        { pattern: task.schedule, tz: 'UTC' },
        {
          name,
          opts: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 5_000 },
            removeOnComplete: true,
            removeOnFail: 50,
          },
        },
      );
    }
    // Schedules outlive the code that made them, so remove any that this release no longer has.
    for (const { key } of await queue.getJobSchedulers()) {
      if (!(key in this.tasks)) await queue.removeJobScheduler(key);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.#worker) await closeWorker(this.#worker, this.redis);
    await this.#queue?.close();
    this.redis.disconnect();
  }

  async run(name: string): Promise<void> {
    const task = this.tasks[name];
    if (!task) return;
    const count = await task.run();
    if (count > 0) this.logger.info({ task: name, count }, 'maintenance task changed rows');
  }

  private async createPartitions(): Promise<number> {
    return await this.call(sql`app.ensure_month_partitions(3)`);
  }

  private async deleteOldEvents(): Promise<number> {
    return await this.db.transaction(async (tx) => {
      const deleted = await Promise.all([
        tx
          .deleteFrom('outbox_events')
          .where('published_at', '<', sql<Date>`now() - interval '7 days'`)
          .executeTakeFirst(),
        // Kept longer than the events, or an event delivered late would be applied twice.
        tx
          .deleteFrom('processed_events')
          .where('processed_at', '<', sql<Date>`now() - interval '21 days'`)
          .executeTakeFirst(),
        tx
          .deleteFrom('idempotency_keys')
          .where('expires_at', '<', sql<Date>`now()`)
          .executeTakeFirst(),
        // The provider tries for three days.
        tx
          .deleteFrom('webhook_events')
          .where('received_at', '<', sql<Date>`now() - interval '30 days'`)
          .executeTakeFirst(),
      ]);
      return deleted.reduce((sum, result) => sum + Number(result.numDeletedRows), 0);
    });
  }

  private async purgeSoftDeleted(): Promise<number> {
    return await this.untilZero(sql`app.purge_soft_deleted(${purgeBatch})`);
  }

  /** One organization at a time, so that a problem with one does not keep the others. */
  private async purgeClosedOrganizations(): Promise<number> {
    const due = await this.db.transaction(
      async (tx) =>
        (await sql<{ id: string }>`select id from app.organizations_to_purge() id`.execute(tx)).rows,
    );
    const failures: unknown[] = [];
    for (const { id } of due) {
      try {
        await this.db.transaction(async (tx) => {
          // A large organization takes longer than the usual minute, and nobody is waiting.
          await sql`select set_config('statement_timeout', '30min', true)`.execute(tx);
          await sql`select app.purge_organization(${id})`.execute(tx);
        });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `could not purge ${failures.length} of ${due.length} organizations`);
    }
    return due.length;
  }

  /** Audit entries by plan, the months this emptied, then sign-ins, invitations, notifications and conversations. */
  private async applyRetention(): Promise<number> {
    const entries = await this.untilZero(sql`app.delete_expired_audit_logs(${purgeBatch})`);
    const months = await this.call(sql`app.drop_empty_audit_partitions()`);
    const signIns = await this.call(sql`app.drop_old_login_events()`);
    const invitations = await this.untilZero(sql`app.delete_old_invitations(${purgeBatch})`);
    const notifications = await this.untilZero(sql`app.delete_old_notifications(${purgeBatch})`);
    const conversations = await this.untilZero(sql`app.delete_old_conversations(${purgeBatch})`);
    return entries + months + signIns + invitations + notifications + conversations;
  }

  /** One transaction per batch keeps locks short. */
  private async untilZero(batch: RawBuilder<unknown>): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.call(batch);
      total += count;
      if (count === 0) return total;
    }
  }

  private async call(fn: RawBuilder<unknown>): Promise<number> {
    return await this.db.transaction(async (tx) => {
      const { rows } = await sql<{ n: number }>`select ${fn} as n`.execute(tx);
      return rows[0]?.n ?? 0;
    });
  }
}
