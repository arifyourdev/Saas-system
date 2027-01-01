import type { StatusCategory, WorkflowStatus } from '@saas/contracts';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { keepPlan } from '../../../platform/database/prepared.js';

const selectStatuses = (tx: TenantTx, orgId: string, projectId: string) =>
  tx
    .selectFrom('workflow_statuses')
    .modifyFront(keepPlan)
    .select(['id', 'name', 'category', 'wip_limit'])
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId);

type StatusRow = Awaited<ReturnType<ReturnType<typeof selectStatuses>['executeTakeFirstOrThrow']>>;
const toStatus = (row: StatusRow): WorkflowStatus => ({
  id: row.id,
  name: row.name,
  category: row.category as StatusCategory,
  wipLimit: row.wip_limit,
});

/** From left to right on the board. */
export async function readStatuses(
  tx: TenantTx,
  orgId: string,
  projectId: string,
): Promise<WorkflowStatus[]> {
  const rows = await selectStatuses(tx, orgId, projectId).orderBy('position').orderBy('id').execute();
  return rows.map(toStatus);
}

export async function readStatus(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  statusId: string,
): Promise<WorkflowStatus | null> {
  const row = await selectStatuses(tx, orgId, projectId).where('id', '=', statusId).executeTakeFirst();
  return row ? toStatus(row) : null;
}
