'use client';

import {
  createRoleSchema,
  orgPermissions,
  projectPermissions,
  updateRoleSchema,
  type Permission,
  type Role,
} from '@saas/contracts';
import { Plus } from 'lucide-react';
import { useState } from 'react';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { plural } from '@/lib/format';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { CheckField, TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Loaded } from '@/ui/loaded';
import { Row, Rows, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { permissionNames } from './permission-names';
import { useRoles } from './queries';

type Scope = Role['scope'];
const parts: { scope: Scope; title: string; description: string }[] = [
  {
    scope: 'org',
    title: 'Roles in the organization',
    description: 'Every member has one. It says what they can do outside of single projects.',
  },
  {
    scope: 'project',
    title: 'Roles in a project',
    description: 'People and teams get one for each project they work in.',
  },
];

export function RolesPage() {
  const roles = useRoles();
  return (
    <>
      <Title text="Roles" />
      {parts.map(({ scope, title, description }) => (
        <Section key={scope} title={title} description={description} actions={<NewRole scope={scope} />}>
          <Loaded query={roles}>
            {(list) => (
              <Rows label={title}>
                {list
                  .filter((role) => role.scope === scope)
                  .map((role) => (
                    <RoleRow key={role.id} role={role} />
                  ))}
              </Rows>
            )}
          </Loaded>
        </Section>
      ))}
    </>
  );
}

function NewRole({ scope }: { scope: Scope }) {
  const { can } = useOrg();
  const creating = useOpen();
  if (!can('role.manage')) return null;
  return (
    <>
      <Button size="sm" onClick={creating.show}>
        <Plus aria-hidden />
        New role
      </Button>
      <RoleDialog {...creating} scope={scope} />
    </>
  );
}

function RoleRow({ role }: { role: Role }) {
  const { orgId, can, keys } = useOrg();
  const looking = useOpen();
  const copying = useOpen();
  const removing = useOpen();
  const remove = useAction({
    run: (api) =>
      ok(api.DELETE('/v1/orgs/{orgId}/roles/{roleId}', { params: { path: { orgId, roleId: role.id } } })),
    stale: [keys.roles],
    done: `The role ${role.name} is deleted`,
    onDone: removing.close,
  });
  const mayManage = can('role.manage');
  const own = mayManage && !role.builtIn;
  return (
    <Row className="py-2.5">
      <div className="grid min-w-0 flex-1 basis-60 gap-0.5">
        <span className="flex items-center gap-2 font-medium">
          <span className="truncate">{role.name}</span>
          {role.builtIn ? null : <Badge>Custom</Badge>}
        </span>
        {role.description ? <span className="text-pretty text-ink-soft">{role.description}</span> : null}
      </div>
      <span className="text-[0.8125rem] whitespace-nowrap text-ink-soft">
        {plural(role.permissions.length, 'permission')}
      </span>
      <span className="flex">
        <Button
          size="sm"
          look="quiet"
          onClick={looking.show}
          aria-label={`${own ? 'Edit' : 'View'} ${role.name}`}
        >
          {own ? 'Edit' : 'View'}
        </Button>
        {mayManage ? (
          <Button size="sm" look="quiet" onClick={copying.show} aria-label={`Copy ${role.name}`}>
            Copy
          </Button>
        ) : null}
        {own ? (
          <Button size="sm" look="quiet" onClick={removing.show} aria-label={`Delete ${role.name}`}>
            Delete
          </Button>
        ) : null}
      </span>
      <RoleDialog key={`edit-${role.version}`} {...looking} scope={role.scope} role={role} readOnly={!own} />
      <RoleDialog key={`copy-${role.version}`} {...copying} scope={role.scope} from={role} />
      <Confirm
        {...removing}
        title={`Delete ${role.name}?`}
        confirmLabel="Delete role"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>This works only while nobody has the role. Give them another one first.</p>
      </Confirm>
    </Row>
  );
}

interface RoleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: Scope;
  /** The one to change or look at. Without it a new one is made. */
  role?: Role;
  /** Where a new one starts. */
  from?: Role;
  readOnly?: boolean;
}

function RoleDialog({ open, onOpenChange, scope, role, from, readOnly = false }: RoleDialogProps) {
  const { orgId, can, keys } = useOrg();
  const all: readonly Permission[] = scope === 'org' ? orgPermissions : projectPermissions;
  // Seeing the place comes with every other permission in it.
  const least: Permission = scope === 'org' ? 'org.read' : 'project.read';
  const start = role ?? from;
  const held = (permission: Permission) => scope === 'project' || can(permission);
  const [chosen, setChosen] = useState<ReadonlySet<Permission>>(
    // A copy cannot give more than its maker has.
    new Set(role?.permissions ?? from?.permissions.filter(held) ?? [least]),
  );
  const save = useAction({
    run: (api, body: { name: string; description: string; permissions: Permission[] }) =>
      role
        ? ok(
            api.PATCH('/v1/orgs/{orgId}/roles/{roleId}', {
              params: { path: { orgId, roleId: role.id }, header: ifVersion(role.version) },
              body,
            }),
          )
        : ok(api.POST('/v1/orgs/{orgId}/roles', { params: { path: { orgId } }, body: { scope, ...body } })),
    stale: [keys.roles, keys.access],
    done: ({ name }) => `The role ${name} is saved`,
    onDone: () => {
      onOpenChange(false);
    },
    quiet: true,
  });
  const boxes = (
    <fieldset className="grid gap-2.5">
      <legend className="mb-2 font-medium">
        {readOnly ? 'People with this role can' : 'People with this role can…'}
      </legend>
      {all.map((permission) => {
        return (
          <CheckField
            key={permission}
            name={permission}
            label={permissionNames[permission]}
            checked={chosen.has(permission)}
            disabled={readOnly || permission === least || !held(permission)}
            hint={!readOnly && !held(permission) ? 'You cannot give what you do not have.' : undefined}
            onCheckedChange={(checked) => {
              const next = new Set(chosen);
              if (checked) next.add(permission);
              else next.delete(permission);
              setChosen(next);
            }}
          />
        );
      })}
    </fieldset>
  );
  const permissions = all.filter((permission) => chosen.has(permission));
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      title={role ? (readOnly ? role.name : `Edit ${role.name}`) : 'New role'}
      description={
        readOnly
          ? role?.builtIn
            ? 'This role is part of the product and stays as it is. Copy it to make one like it.'
            : undefined
          : role
            ? 'A change applies at once to everyone who has this role.'
            : undefined
      }
    >
      {readOnly ? (
        boxes
      ) : (
        <Form
          schema={
            role
              ? updateRoleSchema.required({ name: true, description: true, permissions: true })
              : createRoleSchema.transform(({ name, description, permissions: list }) => ({
                  name,
                  description,
                  permissions: list,
                }))
          }
          prepare={({ name, description }) => ({
            ...(role ? {} : { scope }),
            name,
            description,
            permissions,
          })}
          submitLabel={role ? 'Save' : 'Create role'}
          submit={save.mutateAsync}
        >
          <TextField
            name="name"
            label="Name"
            autoFocus
            autoComplete="off"
            defaultValue={role?.name ?? (from ? `${from.name} copy` : '')}
          />
          <TextField
            name="description"
            label="Description"
            autoComplete="off"
            defaultValue={start?.description ?? ''}
          />
          {boxes}
        </Form>
      )}
    </Dialog>
  );
}
