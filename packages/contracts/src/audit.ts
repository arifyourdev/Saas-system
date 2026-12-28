import { z } from 'zod';

import { pageQuerySchema } from './pagination.js';
import { personSchema } from './projects.js';

export const auditEntrySchema = z
  .object({
    id: z.uuid(),
    at: z.iso.datetime(),
    /** null when the system did it. */
    actor: personSchema.nullable(),
    actorType: z.enum(['user', 'support', 'ai', 'system']),
    /** `<target>.<past tense>`, such as `role.updated`. */
    action: z.string(),
    targetType: z.string(),
    targetId: z.uuid().nullable(),
    /** What changed, usually with the value before and after. */
    metadata: z.record(z.string(), z.json()),
    ip: z.string().nullable(),
    /** The `x-request-id` of the request that did it. */
    requestId: z.string().nullable(),
  })
  .meta({ id: 'AuditEntry' });
export type AuditEntry = z.infer<typeof auditEntrySchema>;
export const auditEntryListSchema = z
  .object({ data: z.array(auditEntrySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'AuditEntryList' });

const name = z.string().regex(/^[a-z_]+(\.[a-z_]+)?$/, 'Expected a name such as role.updated');
export const auditQuerySchema = pageQuerySchema.extend({
  action: name.optional(),
  actorUserId: z.uuid().optional(),
  targetType: name.optional(),
  targetId: z.uuid().optional(),
  /** From this moment on. */
  from: z.iso.datetime({ offset: true }).optional(),
  /** Up to, but not including, this moment. */
  to: z.iso.datetime({ offset: true }).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;
