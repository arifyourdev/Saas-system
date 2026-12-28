import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import { Indexing, indexingDue, sourceTypes, type SourceType } from '../application/indexing.js';
import { AiService } from '../infrastructure/ai-service.js';

const sources: Record<string, SourceType> = {
  project: 'project',
  task: 'task',
  comment: 'comment',
  file: 'attachment',
};
const positionSchema = z.object({
  type: z.enum(sourceTypes).default('project'),
  after: z.uuid().nullable().default(null),
});
const changedSchema = z.object({ changed: z.array(z.string()) });
/** Only these are searchable. Moving a task on the board changes nothing here. */
const searchable = ['title', 'description'];

const changesText = (payload: DomainEvent['payload']): boolean =>
  changedSchema.parse(payload).changed.some((field) => searchable.includes(field));

/** Makes text findable for the assistant soon after someone wrote it. */
@Injectable()
export class IndexContent implements ExternalConsumer {
  readonly name = 'ai-index';
  readonly eventTypes = [
    ...['project.created', 'project.updated', 'project.deleted'],
    ...['task.created', 'task.updated', 'task.deleted'],
    ...['comment.created', 'comment.updated', 'comment.deleted'],
    ...['file.ready', 'file.deleted', 'organization.updated', indexingDue],
  ];

  constructor(
    private readonly ai: AiService,
    private readonly indexing: Indexing,
  ) {}

  async deliver({ orgId, type, aggregateId: id, payload }: DomainEvent): Promise<void> {
    if (!orgId || !this.ai.available) return;
    if (type === indexingDue) await this.indexing.readPage(orgId, positionSchema.parse(payload));
    else if (type === 'organization.updated') await this.indexing.forgetIfDisabled(orgId);
    else if (type === 'project.deleted') await this.indexing.forgetProject(orgId, id);
    else if (type !== 'task.updated' || changesText(payload)) {
      const source = sources[type.split('.')[0] ?? ''];
      if (source) await this.indexing.update(orgId, source, id);
    }
  }
}
