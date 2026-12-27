import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { IdentityDb } from '../../../platform/database/identity-db.js';
import type { MaintenanceTask } from '../../../platform/maintenance/maintenance.js';

/** Removes what is no longer needed: old sessions and links, and addresses that never finished registering. */
@Injectable()
export class CleanUpIdentity implements MaintenanceTask {
  readonly name = 'clean-up-identity';
  readonly schedule = '40 1 * * *';

  constructor(private readonly db: IdentityDb) {}

  async run(): Promise<number> {
    return await this.db.transaction(async (tx) => {
      const sessions = await tx
        .deleteFrom('identity.sessions')
        .where('expires_at', '<', sql<Date>`now() - interval '30 days'`)
        .executeTakeFirst();
      const links = await tx
        .deleteFrom('identity.one_time_tokens')
        .where('expires_at', '<', sql<Date>`now() - interval '7 days'`)
        .executeTakeFirst();
      const abandoned = await tx
        .updateTable('identity.users')
        .set({ status: 'erased', email: null, display_name: 'Deleted user', deleted_at: sql<Date>`now()` })
        .where('email_verified_at', 'is', null)
        .where('status', '=', 'active')
        .where('created_at', '<', sql<Date>`now() - interval '30 days'`)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('identity.one_time_tokens as t')
                .select('t.id')
                .whereRef('t.user_id', '=', 'identity.users.id')
                .where('t.used_at', 'is', null)
                .where('t.expires_at', '>', sql<Date>`now()`),
            ),
          ),
        )
        .executeTakeFirst();
      return Number(sessions.numDeletedRows + links.numDeletedRows + abandoned.numUpdatedRows);
    });
  }
}
