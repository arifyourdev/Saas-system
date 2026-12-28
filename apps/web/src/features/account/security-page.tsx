'use client';

import { changePasswordSchema, oauthProviders, type OAuthProviderName } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { useAction } from '@/api/use-action';
import { useApi } from '@/services';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Dialog, useOpen } from '@/ui/dialog';
import { PasswordField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Row, Rows, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { ProviderIcon, providerNames } from '../auth/providers';
import { useProfile } from '../org/organizations';
import { LoginHistory, Sessions } from './sessions';
import { TwoStep } from './two-step';

export function SecurityPage() {
  const profile = useProfile();
  return (
    <>
      <Title text="Security" />
      <Loaded query={profile} skeleton={<Skeleton rows={4} className="h-16" />}>
        {({ hasPassword, mfaEnabled, recoveryCodesLeft, identities }) => (
          <Section title="Signing in">
            <Rows label="Ways to sign in">
              <Password exists={hasPassword} />
              <TwoStep enabled={mfaEnabled} codesLeft={recoveryCodesLeft} />
              <Identities connected={identities} />
            </Rows>
          </Section>
        )}
      </Loaded>
      <Sessions />
      <LoginHistory />
    </>
  );
}

function Password({ exists }: { exists: boolean }) {
  const editing = useOpen();
  const save = useAction({
    run: (api, body: { password: string }) => ok(api.PUT('/v1/me/password', { body })),
    stale: [keys.me, keys.sessions],
    done: 'The password is set. All your other sessions are signed out',
    onDone: editing.close,
    quiet: true,
  });
  return (
    <Row className="py-3">
      <div className="grid min-w-0 flex-1 basis-60 gap-0.5">
        <span className="font-medium">Password</span>
        <span className="text-ink-soft">
          {exists ? 'Set. Changing it signs you out everywhere else.' : 'You have none yet.'}
        </span>
      </div>
      <Button size="sm" onClick={editing.show}>
        {exists ? 'Change password' : 'Set a password'}
      </Button>
      <Dialog {...editing} title={exists ? 'Change password' : 'Set a password'}>
        <Form schema={changePasswordSchema} submitLabel="Save password" submit={save.mutateAsync}>
          <PasswordField
            name="password"
            label="New password"
            hint="At least 12 characters. A few random words work well."
            autoComplete="new-password"
            autoFocus
          />
        </Form>
      </Dialog>
    </Row>
  );
}

/** Accounts elsewhere that open this one. */
function Identities({ connected }: { connected: OAuthProviderName[] }) {
  const api = useApi();
  const options = useQuery({
    queryKey: keys.signInOptions,
    queryFn: () => ok(api.GET('/v1/auth/options')),
    staleTime: Infinity,
  });
  const offered = options.data?.oauth ?? [];
  // One that is no longer offered can still be disconnected.
  return oauthProviders
    .filter((provider) => connected.includes(provider) || offered.includes(provider))
    .map((provider) => (
      <Identity key={provider} provider={provider} connected={connected.includes(provider)} />
    ));
}

function Identity({ provider, connected }: { provider: OAuthProviderName; connected: boolean }) {
  const name = providerNames[provider];
  const params = { path: { provider } };
  const connect = useAction({
    run: (api) => ok(api.POST('/v1/me/identities/{provider}', { params })),
    onDone: ({ url }) => {
      window.location.assign(url);
    },
  });
  const disconnect = useAction({
    run: (api) => ok(api.DELETE('/v1/me/identities/{provider}', { params })),
    stale: [keys.me],
    done: `${name} is disconnected`,
  });
  return (
    <Row className="py-3">
      <span className="flex min-w-0 flex-1 basis-60 items-center gap-2 font-medium [&_svg]:size-4.5">
        <ProviderIcon provider={provider} />
        {name}
        {connected ? <Badge tone="good">Connected</Badge> : null}
      </span>
      {connected ? (
        <Button
          size="sm"
          aria-label={`Disconnect ${name}`}
          pending={disconnect.isPending}
          onClick={() => {
            disconnect.mutate();
          }}
        >
          Disconnect
        </Button>
      ) : (
        <Button
          size="sm"
          aria-label={`Connect ${name}`}
          pending={connect.isPending || connect.isSuccess}
          onClick={() => {
            connect.mutate();
          }}
        >
          Connect
        </Button>
      )}
    </Row>
  );
}
