'use client';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { ButtonLink } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Switch } from '@/ui/field';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { Panel, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { useProfile } from '../org/organizations';

export function SecuritySettingsPage() {
  const { orgId, org, can, keys } = useOrg();
  const profile = useProfile();
  const requiring = useOpen();
  const { requireMfa } = org.security;
  const save = useAction({
    run: (api, required: boolean) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/security', {
          params: { path: { orgId }, header: ifVersion(org.version) },
          body: { requireMfa: required },
        }),
      ),
    stale: [keys.organization],
    done: ({ security }) =>
      security.requireMfa ? 'Two-step sign-in is now required' : 'Two-step sign-in is no longer required',
    onDone: requiring.close,
  });
  return (
    <>
      <Title text="Security settings" />
      <Section title="Signing in">
        <Loaded query={profile} skeleton={<Skeleton className="h-24" />}>
          {({ mfaEnabled }) => (
            <Panel className="grid gap-4">
              <Switch
                name="requireMfa"
                label="Require two-step sign-in"
                hint="Members need a code from an app on their phone, besides their password, to open this organization. A stolen password alone is then not enough."
                checked={requireMfa}
                disabled={!can('security.manage') || save.isPending || (!requireMfa && !mfaEnabled)}
                onCheckedChange={(required) => {
                  if (required) requiring.show();
                  else save.mutate(false);
                }}
              />
              {!requireMfa && !mfaEnabled ? (
                <Notice
                  action={
                    <ButtonLink size="sm" href="/account/security">
                      Set it up
                    </ButtonLink>
                  }
                >
                  Set up two-step sign-in for yourself first. Otherwise you would lock yourself out.
                </Notice>
              ) : null}
            </Panel>
          )}
        </Loaded>
      </Section>
      <Confirm
        {...requiring}
        title="Require two-step sign-in?"
        confirmLabel="Require it"
        pending={save.isPending}
        onConfirm={() => {
          save.mutate(true);
        }}
      >
        <p>
          Members who have not set it up yet cannot open {org.name} until they do. They are guided through it
          when they next open a page.
        </p>
      </Confirm>
    </>
  );
}
