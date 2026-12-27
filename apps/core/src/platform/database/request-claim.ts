import { AsyncLocalStorage } from 'node:async_hooks';

import { sql, type Transaction } from 'kysely';

import { AppError } from '../errors/app-error.js';

/** The current request's hold on its Idempotency-Key. Set only while a handler runs with one. */
export interface RequestClaim {
  id: string;
  orgId: string;
  userId: string;
}

export const requestClaim = new AsyncLocalStorage<RequestClaim>();

/**
 * Notes "this request has taken effect" in the transaction that makes the change, so both commit or neither
 * does. Saving the note afterwards would leave a gap: a crash inside it would let a retry repeat the change.
 */
export async function markApplied<Schema>(
  tx: Transaction<Schema>,
  scope: { orgId: string; userId: string | null },
): Promise<void> {
  const claim = requestClaim.getStore();
  if (!claim || claim.orgId !== scope.orgId || claim.userId !== scope.userId) return;
  const { rows } = await sql<{ wrote: boolean }>`
    select pg_current_xact_id_if_assigned() is not null as wrote`.execute(tx);
  if (!rows[0]?.wrote) return; // it only read, so repeating it is harmless
  const marked = await sql`
    update core.idempotency_keys set applied_at = now() where id = ${claim.id}`.execute(tx);
  // A retry took over because this attempt seemed dead. Give way, or the change would happen twice.
  if (marked.numAffectedRows === 0n) throw new AppError('request_in_progress');
}
