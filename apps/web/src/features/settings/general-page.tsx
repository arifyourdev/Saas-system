'use client';

import { preferencesSchema, updateOrganizationSchema, type Preferences } from '@saas/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { z } from 'zod';

import { ifVersion, ok } from '@/api/client';
import { keys as allKeys } from '@/api/keys';
import { useAction } from '@/api/use-action';
import { toWords } from '@/lib/format';
import { Button } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Panel, Section } from '@/ui/page';
import { PickerField } from '@/ui/picker';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { closeSchema } from './close-schema';

export function GeneralSettingsPage() {
  const { org, can } = useOrg();
  return (
    <>
      <Title text="Settings" />
      <Section title="Organization">
        {/* Starts over when someone else changed it, so that saving cannot undo what they did. */}
        {can('org.update') ? <Edit key={org.version} /> : <Overview />}
      </Section>
      <Leave />
    </>
  );
}

function Overview() {
  const { org, role } = useOrg();
  return (
    <Panel>
      <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-y-2 [&_dt]:text-ink-soft">
        <dt>Name</dt>
        <dd>{org.name}</dd>
        <dt>Time zone</dt>
        <dd>{zoneName(org.preferences.timezone)}</dd>
        <dt>Your role</dt>
        <dd>{role}</dd>
      </dl>
    </Panel>
  );
}

function Edit() {
  const { orgId, org, keys } = useOrg();
  const [timezone, setTimezone] = useState(org.preferences.timezone);
  const [weekStartsOn, setWeekStartsOn] = useState(org.preferences.weekStartsOn);
  const save = useAction({
    run: (api, body: z.output<typeof updateOrganizationSchema>) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}', {
          params: { path: { orgId }, header: ifVersion(org.version) },
          body,
        }),
      ),
    stale: [keys.organization, allKeys.organizations],
    done: 'Saved',
    quiet: true,
  });
  return (
    <Panel>
      <Form
        schema={updateOrganizationSchema.required({ name: true })}
        prepare={({ name }) => ({ name, preferences: { timezone, weekStartsOn } })}
        submitLabel="Save"
        submit={save.mutateAsync}
      >
        <TextField name="name" label="Name" defaultValue={org.name} autoComplete="off" />
        <div className="grid gap-4 sm:grid-cols-2">
          <PickerField
            name="preferences.timezone"
            label="Time zone"
            searchable
            hint="Says when a day begins, for example for reminders of due dates."
            options={zones(timezone).map((zone) => ({ value: zone, label: zoneName(zone) }))}
            value={timezone}
            onChange={setTimezone}
          />
          <PickerField
            name="preferences.weekStartsOn"
            label="A week starts on"
            options={weekDays.map((day) => ({ value: day, label: toWords(day) }))}
            value={weekStartsOn}
            onChange={(value) => {
              setWeekStartsOn(value as Preferences['weekStartsOn']);
            }}
          />
        </div>
      </Form>
    </Panel>
  );
}

const weekDays = preferencesSchema.shape.weekStartsOn.unwrap().options;
const zoneName = (zone: string): string => zone.replaceAll('_', ' ');
/** The browser knows them all, but not every browser counts UTC among them. */
const zones = (current: string): string[] => [
  ...new Set(['UTC', current, ...Intl.supportedValuesOf('timeZone')]),
];

function Leave() {
  const { orgId, org, can, keys } = useOrg();
  const router = useRouter();
  const leaving = useOpen();
  const closing = useOpen();
  const gone = () => {
    router.replace('/orgs');
  };
  const leave = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}/me', { params: { path: { orgId } } })),
    stale: [allKeys.organizations],
    done: `You left ${org.name}`,
    onDone: gone,
  });
  const close = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}', { params: { path: { orgId } } })),
    stale: [allKeys.organizations, keys.organization],
    done: `${org.name} is closed`,
    onDone: gone,
    quiet: true,
  });
  return (
    <Section title={can('org.delete') ? 'Leave or close' : 'Leave'}>
      <Panel className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-prose">
            Leaving takes away your access at once. Your open tasks are then assigned to nobody. What you
            wrote stays.
          </p>
          <Button onClick={leaving.show}>Leave organization</Button>
        </div>
        {can('org.delete') ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-prose">
              Closing ends access for everyone at once and cancels the paid plan. All data is deleted for good
              after 30 days.
            </p>
            <Button look="danger" onClick={closing.show}>
              Close organization
            </Button>
          </div>
        ) : null}
      </Panel>
      <Confirm
        {...leaving}
        title={`Leave ${org.name}?`}
        confirmLabel="Leave organization"
        danger
        pending={leave.isPending}
        onConfirm={() => {
          leave.mutate();
        }}
      >
        <p>To come back you need a new invitation.</p>
      </Confirm>
      <Dialog
        {...closing}
        title={`Close ${org.name}?`}
        description="Everyone loses access to its projects, tasks and files. This page cannot undo it."
      >
        <Form
          schema={closeSchema(org.name)}
          submitLabel="Close organization"
          submitLook="danger"
          submit={() => close.mutateAsync()}
        >
          <TextField name="name" label={`Type ${org.name} to confirm`} autoComplete="off" autoFocus />
        </Form>
      </Dialog>
    </Section>
  );
}
