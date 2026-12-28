import { Injectable } from '@nestjs/common';
import type { AiPreference, SetAiPreference } from '@saas/contracts';

import { CoreDb } from '../../../platform/database/core-db.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { recordAudit } from '../../audit/index.js';
import { AiService } from '../infrastructure/ai-service.js';

/**
 * Short notes that the assistant reads before every answer, such as "sprints last two weeks". They are its only
 * memory across conversations. Everyone can read them, so nothing shapes the answers in secret.
 */
@Injectable()
export class AiPreferences {
  constructor(
    private readonly db: CoreDb,
    private readonly ai: AiService,
  ) {}

  list(access: OrgAccess): Promise<{ data: AiPreference[] }> {
    return this.ai.listPreferences(access.orgId);
  }

  async add(access: OrgAccess, { content }: SetAiPreference): Promise<AiPreference> {
    const added = await this.ai.addPreference(access.orgId, access.userId, content);
    await this.note(access, 'ai_preference.created', added.id, content);
    return added;
  }

  async set(access: OrgAccess, id: string, { content }: SetAiPreference): Promise<AiPreference> {
    const changed = await this.ai.setPreference(access.orgId, id, content);
    await this.note(access, 'ai_preference.updated', id, content);
    return changed;
  }

  async remove(access: OrgAccess, id: string): Promise<void> {
    await this.ai.deletePreference(access.orgId, id);
    await this.note(access, 'ai_preference.deleted', id);
  }

  private async note(access: OrgAccess, action: string, targetId: string, content?: string): Promise<void> {
    await this.db.tenant(access, (tx) =>
      recordAudit(tx, {
        orgId: access.orgId,
        actorUserId: access.userId,
        action,
        targetType: 'ai_preference',
        targetId,
        metadata: content === undefined ? {} : { content },
      }),
    );
  }
}
