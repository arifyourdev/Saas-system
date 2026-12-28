import type { TenantTx } from '../../../platform/database/core-db.js';
import type { Json } from '../../../platform/database/schema.js';
import { workContext } from '../../../platform/context/work-context.js';

export interface AuditRecord {
  orgId: string;
  /** null when the system did it. */
  actorUserId: string | null;
  /** `<target>.<past tense>`, such as `role.updated`. */
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Json;
}

/**
 * Records a security-relevant action in the same transaction as the action, so one cannot happen without the
 * other. The database lets the application add rows but not change or remove them.
 */
export async function recordAudit(tx: TenantTx, entry: AuditRecord): Promise<void> {
  const { requestId, ip } = workContext.getStore() ?? {};
  await tx
    .insertInto('audit_logs')
    .values({
      org_id: entry.orgId,
      actor_type: entry.actorUserId === null ? 'system' : 'user',
      actor_user_id: entry.actorUserId,
      action: entry.action,
      target_type: entry.targetType,
      target_id: entry.targetId,
      metadata: JSON.stringify(entry.metadata ?? {}),
      ip: ip ?? null,
      request_id: requestId ?? null,
    })
    .execute();
}
