import { Injectable } from '@nestjs/common';
import type { AiFeature } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { OrgAccessReader } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';
import { features } from '../domain/features.js';
import { RunTokens, runTokenSeconds } from './run-tokens.js';
import { readToday } from './today.js';

/** Lets a run work for the next few minutes, if the person it works for still may. */
@Injectable()
export class RunGrants {
  constructor(
    private readonly db: CoreDb,
    private readonly orgAccess: OrgAccessReader,
    private readonly tokens: RunTokens,
  ) {}

  /** Asked for at the start and again and again, so that losing access or cancelling ends a run on its way. */
  async renew(orgId: string, runId: string) {
    const { run, today } = await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const run = await tx
        .selectFrom('ai_requests as r')
        .innerJoin('organizations as o', 'o.id', 'r.org_id')
        .innerJoin('identity.users as u', 'u.id', 'r.user_id')
        .select(['r.user_id', 'r.project_id', 'r.feature', 'r.finished_at'])
        .select(['o.name as organization', 'o.ai_enabled', 'u.display_name as person'])
        // Whether it was about a project that is gone by now. The reference is emptied when a project is erased.
        .select(sql<boolean>`o.deleted_at is null and o.status = 'active'`.as('open'))
        .where('r.org_id', '=', orgId)
        .where('r.id', '=', runId)
        .executeTakeFirst();
      if (!run) throw new AppError('not_found');
      return { run, today: await readToday(tx, orgId) };
    });
    if (run.finished_at) throw new AppError('conflict', 'This run is over');
    if (!run.ai_enabled || !run.open) throw new AppError('forbidden', 'The assistant is turned off');
    const access = await this.orgAccess.find(orgId, run.user_id);
    if (!access?.permissions.has('ai.use')) throw new AppError('forbidden', 'This person may not use it');
    const { project_id: projectId } = run;
    if (projectId) {
      await this.db.tenant(access, (tx) => requireInProject(tx, access, projectId, 'project.read'));
    }
    const { tools } = features[run.feature as AiFeature];
    return {
      token: await this.tokens.sign({ orgId, userId: run.user_id, runId, projectId, tools }),
      expiresInSeconds: runTokenSeconds,
      today: today.date,
      weekday: today.weekday,
      timezone: today.timezone,
      organization: run.organization,
      person: run.person,
    };
  }
}
