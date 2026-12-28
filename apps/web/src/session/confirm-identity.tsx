'use client';

import { reauthenticateSchema } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useStore } from 'zustand';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { useServices } from '@/services';
import { Dialog } from '@/ui/dialog';
import { PasswordField, TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Loaded } from '@/ui/loaded';

/** Opens by itself when the API asks for it, and the request that needed it then goes on. */
export function ConfirmIdentity() {
  const { api, identityCheck } = useServices();
  const { open } = useStore(identityCheck.store);
  const profile = useQuery({ queryKey: keys.me, queryFn: () => ok(api.GET('/v1/me')), enabled: open });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) identityCheck.finish(false);
      }}
      title="Confirm that it is you"
      description="This step needs a recent proof of who you are. We ask at most once every few minutes."
    >
      <Loaded query={profile}>
        {({ hasPassword, mfaEnabled }) =>
          hasPassword || mfaEnabled ? (
            <Form
              schema={reauthenticateSchema}
              submitLabel="Confirm"
              submit={async (body) => {
                await ok(api.POST('/v1/me/reauthenticate', { body }));
                identityCheck.finish(true);
              }}
            >
              {mfaEnabled ? (
                <TextField
                  name="code"
                  label="Code from your authenticator app"
                  hint="Or one of your recovery codes."
                  autoComplete="one-time-code"
                  autoFocus
                />
              ) : (
                <PasswordField
                  name="password"
                  label="Your password"
                  autoComplete="current-password"
                  autoFocus
                />
              )}
            </Form>
          ) : (
            <p>
              Your account has no password yet. <Link href="/login">Sign in again</Link>, and then repeat this
              step.
            </p>
          )
        }
      </Loaded>
    </Dialog>
  );
}
