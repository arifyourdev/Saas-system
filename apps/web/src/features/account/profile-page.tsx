'use client';

import { changeNameSchema } from '@saas/contracts';
import { useQueryClient } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { useAction } from '@/api/use-action';
import { TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Panel, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { useProfile } from '../org/organizations';

export function ProfilePage() {
  const profile = useProfile();
  const queryClient = useQueryClient();
  const rename = useAction({
    run: (api, body: { displayName: string }) => ok(api.PUT('/v1/me/name', { body })),
    done: 'Saved',
    // It is shown next to everything this person did.
    stale: [['org']],
    onDone: (saved) => {
      queryClient.setQueryData(keys.me, saved);
    },
    quiet: true,
  });
  return (
    <>
      <Title text="Your account" />
      <Section title="Profile">
        <Panel>
          <Loaded query={profile} skeleton={<Skeleton rows={3} />}>
            {({ displayName, email }) => (
              <Form schema={changeNameSchema} submitLabel="Save" submit={rename.mutateAsync}>
                <TextField
                  name="displayName"
                  label="Name"
                  hint="Everyone in your organizations sees it."
                  autoComplete="name"
                  defaultValue={displayName}
                />
                <div className="grid gap-1.5">
                  <span className="font-medium">Email address</span>
                  <span className="wrap-anywhere">{email}</span>
                </div>
              </Form>
            )}
          </Loaded>
        </Panel>
      </Section>
    </>
  );
}
