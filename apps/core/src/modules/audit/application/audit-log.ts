import { Injectable } from '@nestjs/common';
import type { AuditEntry, AuditQuery } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import { CoreDb } from '../../../platform/database/core-db.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';

@Injectable()
export class AuditLog {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess, { cursor, limit, ...filter }: AuditQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = tx
        .selectFrom('audit_logs as l')
        .leftJoin('identity.users as u', 'u.id', 'l.actor_user_id')
        .select(['l.id', 'l.occurred_at', 'l.actor_type', 'l.actor_user_id', 'u.display_name', 'l.action'])
        .select(['l.target_type', 'l.target_id', 'l.metadata', 'l.ip', 'l.request_id'])
        .where('l.org_id', '=', access.orgId);
      if (filter.action) query = query.where('l.action', '=', filter.action);
      if (filter.actorUserId) query = query.where('l.actor_user_id', '=', filter.actorUserId);
      if (filter.targetType) query = query.where('l.target_type', '=', filter.targetType);
      if (filter.targetId) query = query.where('l.target_id', '=', filter.targetId);
      if (filter.from) query = query.where('l.occurred_at', '>=', new Date(filter.from));
      if (filter.to) query = query.where('l.occurred_at', '<', new Date(filter.to));
      return readPage(
        query,
        { cursor, limit },
        { by: sql`l.occurred_at`, type: 'timestamptz', descending: true, id: sql`l.id` },
      );
    });
    return {
      data: rows.map((row): AuditEntry => ({
        id: row.id,
        at: row.occurred_at.toISOString(),
        actor: row.actor_user_id ? { userId: row.actor_user_id, displayName: row.display_name ?? '' } : null,
        actorType: row.actor_type as AuditEntry['actorType'],
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        metadata: z.record(z.string(), z.json()).parse(row.metadata),
        ip: row.ip,
        requestId: row.request_id,
      })),
      nextCursor,
    };
  }
}
