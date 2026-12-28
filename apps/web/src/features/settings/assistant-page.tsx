'use client';

import { setAiPreferenceSchema, updateAiSettingsSchema, type AiPreference } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { z } from 'zod';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { formatNumber } from '@/lib/format';
import { useApi } from '@/services';
import { PersonName } from '@/ui/avatar';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { Switch, TextAreaField, TextField } from '@/ui/field';
import { asNumber, Form } from '@/ui/form';
import { Empty, Loaded, Skeleton } from '@/ui/loaded';
import { Meter } from '@/ui/meter';
import { Notice } from '@/ui/notice';
import { Panel, Row, Rows, Section, Table } from '@/ui/page';
import { Title } from '@/ui/title';
import { useAssistant } from '../assistant/queries';
import { featureNames } from '../assistant/run-text';
import { useOrg } from '../org/org-context';

export function AssistantSettingsPage() {
  const { org, can } = useOrg();
  const { data } = useAssistant();
  if (!can('ai.manage')) {
    return (
      <>
        <Title text="Assistant" />
        <Notice tone="warn">
          You do not have access to this. Ask an administrator of the organization if you need it.
        </Notice>
      </>
    );
  }
  return (
    <>
      <Title text="Assistant" />
      {data && !data.available ? (
        <Notice>This installation has no assistant yet. Whoever runs it can add one.</Notice>
      ) : null}
      {/* Starts over when someone else changed it, so that saving cannot undo what they did. */}
      <Access key={org.version} />
      <Notes />
      <Usage />
    </>
  );
}

function useSettings(done?: string) {
  const { orgId, org, keys } = useOrg();
  return useAction({
    run: (api, body: z.output<typeof updateAiSettingsSchema>) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/ai', {
          params: { path: { orgId }, header: ifVersion(org.version) },
          body,
        }),
      ),
    stale: [keys.organization, keys.assistant],
    ...(done !== undefined && { done, quiet: true }),
  });
}

function Access() {
  const { org } = useOrg();
  const turn = useSettings();
  const limit = useSettings('Saved');
  const { enabled, memberCreditsPerMonth } = org.ai;
  return (
    <Section title="Assistant">
      <Panel className="grid gap-6">
        <Switch
          name="enabled"
          label="Members can use the assistant"
          hint="It can read what the person who asks can read, and every change waits until a person accepts it. The text of all projects, tasks, comments and files goes to OpenAI, which makes it searchable by meaning. Questions go there too, because OpenAI runs the model."
          checked={turn.isPending ? turn.variables.enabled : enabled}
          disabled={turn.isPending}
          onCheckedChange={(next) => {
            turn.mutate({ enabled: next });
          }}
        />
        <Form
          schema={updateAiSettingsSchema}
          prepare={({ memberCreditsPerMonth: credits }) => ({ memberCreditsPerMonth: asNumber(credits) })}
          submitLabel="Save"
          submitLook="secondary"
          submit={limit.mutateAsync}
        >
          <div className="max-w-sm">
            <TextField
              name="memberCreditsPerMonth"
              label="AI credits for each person a month"
              hint="Leave it empty if everyone may use the credits of the organization as they need."
              inputMode="numeric"
              autoComplete="off"
              defaultValue={memberCreditsPerMonth === null ? '' : String(memberCreditsPerMonth)}
            />
          </div>
        </Form>
      </Panel>
    </Section>
  );
}

function Notes() {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const adding = useOpen();
  const notes = useQuery({
    queryKey: keys.aiNotes,
    queryFn: async () =>
      (await ok(api.GET('/v1/orgs/{orgId}/ai/preferences', { params: { path: { orgId } } }))).data,
  });
  const add = (
    <Button onClick={adding.show}>
      <Plus aria-hidden />
      New note
    </Button>
  );
  return (
    <Section
      title="Notes for the assistant"
      description="It reads them before every answer to anyone in this organization."
      actions={add}
    >
      <Loaded query={notes}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="No notes yet">
              For example “We work in two-week sprints that start on Mondays” or “Write reports in Spanish”.
            </Empty>
          ) : (
            <Rows label="Notes for the assistant">
              {list.map((note) => (
                <NoteRow key={note.id} note={note} />
              ))}
            </Rows>
          )
        }
      </Loaded>
      <NoteDialog {...adding} />
    </Section>
  );
}

function NoteRow({ note }: { note: AiPreference }) {
  const { orgId, keys } = useOrg();
  const editing = useOpen();
  const removing = useOpen();
  const remove = useAction({
    run: (api) =>
      ok(api.DELETE('/v1/orgs/{orgId}/ai/preferences/{id}', { params: { path: { orgId, id: note.id } } })),
    stale: [keys.aiNotes],
    onDone: removing.close,
  });
  const short = note.content.length > 40 ? `${note.content.slice(0, 40)}…` : note.content;
  return (
    <Row>
      <p className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{note.content}</p>
      <span className="flex">
        <IconButton label={`Edit “${short}”`} onClick={editing.show}>
          <Pencil />
        </IconButton>
        <IconButton label={`Delete “${short}”`} onClick={removing.show}>
          <Trash2 />
        </IconButton>
      </span>
      <NoteDialog {...editing} note={note} />
      <Confirm
        {...removing}
        title="Delete this note?"
        confirmLabel="Delete note"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>The assistant does not read it any more from the next answer on.</p>
      </Confirm>
    </Row>
  );
}

interface NoteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  note?: AiPreference;
}

function NoteDialog({ open, onOpenChange, note }: NoteDialogProps) {
  const { orgId, keys } = useOrg();
  const save = useAction({
    run: (api, body: { content: string }) =>
      note
        ? ok(
            api.PUT('/v1/orgs/{orgId}/ai/preferences/{id}', {
              params: { path: { orgId, id: note.id } },
              body,
            }),
          )
        : ok(api.POST('/v1/orgs/{orgId}/ai/preferences', { params: { path: { orgId } }, body })),
    stale: [keys.aiNotes],
    onDone: () => {
      onOpenChange(false);
    },
    quiet: true,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={note ? 'Edit note' : 'New note'}>
      <Form schema={setAiPreferenceSchema} submitLabel={note ? 'Save' : 'Add note'} submit={save.mutateAsync}>
        <TextAreaField
          name="content"
          label="Note"
          hint="At most 500 characters."
          autoFocus
          defaultValue={note?.content}
        />
      </Form>
    </Dialog>
  );
}

function Usage() {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const assistant = useAssistant();
  const usage = useQuery({
    queryKey: keys.aiUsage,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/ai/usage', { params: { path: { orgId } } })),
  });
  const credits = assistant.data?.credits;
  return (
    <Section title="Used this month" description="What someone asked is visible to them alone, also here.">
      {credits ? (
        <Panel>
          <Meter label="AI credits" value={credits.used} max={credits.limit} format={formatNumber} />
        </Panel>
      ) : null}
      <Loaded query={usage} skeleton={<Skeleton rows={4} />}>
        {({ people, features }) =>
          people.length === 0 ? (
            <Empty title="Nobody used the assistant this month" />
          ) : (
            <div className="grid items-start gap-4 lg:grid-cols-2">
              <Table label="By person" head={['Person', 'Requests', 'Credits']}>
                {people.map(({ person, runs, credits: used }) => (
                  <tr key={person.userId}>
                    <td className="w-full">
                      <PersonName person={person} />
                    </td>
                    <Figure value={runs} />
                    <Figure value={used} />
                  </tr>
                ))}
              </Table>
              <Table label="By purpose" head={['Purpose', 'Requests', 'Credits']}>
                {features.map(({ feature, runs, credits: used }) => (
                  <tr key={feature}>
                    <td className="w-full">{featureNames[feature]}</td>
                    <Figure value={runs} />
                    <Figure value={used} />
                  </tr>
                ))}
              </Table>
            </div>
          )
        }
      </Loaded>
    </Section>
  );
}

const Figure = ({ value }: { value: number }) => (
  <td className="text-right tabular-nums">{formatNumber(value)}</td>
);
