import { z } from 'zod';

import { orgPermissions, permissionSchema } from './permissions.js';
import { optionalText, text } from './text.js';

const scope = z.enum(['org', 'project']);
const name = text(60);
const description = optionalText(500);
const permissions = z.array(permissionSchema).max(50);

export const roleSchema = z
  .object({
    id: z.uuid(),
    scope,
    name: z.string(),
    description: z.string(),
    builtIn: z.boolean(),
    permissions: z.array(permissionSchema),
    version: z.number().int(),
  })
  .meta({ id: 'Role' });
export const roleListSchema = z.object({ data: z.array(roleSchema) }).meta({ id: 'RoleList' });

export const createRoleSchema = z
  .strictObject({ scope, name, description: description.default(''), permissions })
  .refine(
    (role) =>
      role.permissions.every(
        (p) => (orgPermissions as readonly string[]).includes(p) === (role.scope === 'org'),
      ),
    { path: ['permissions'], error: 'A role holds permissions of its own scope only' },
  );
export const updateRoleSchema = z.strictObject({
  name: name.optional(),
  description: description.optional(),
  permissions: permissions.optional(),
});
export const assignRoleSchema = z.strictObject({ roleId: z.uuid() });

export const myAccessSchema = z
  .object({
    organizationId: z.uuid(),
    role: z.object({ id: z.uuid(), name: z.string() }),
    permissions: z.array(permissionSchema),
  })
  .meta({ id: 'MyAccess' });

export type Role = z.infer<typeof roleSchema>;
