'use client';

import { secondFactorSchema, signInSchema } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { isProblem } from '@/api/problem';
import { useServices } from '@/services';
import { buttonClass, Button } from '@/ui/button';
import { CheckField, EmailField, PasswordField, TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { ProviderIcon, providerNames } from './providers';
import { useGoOnWhenSignedIn } from './use-signed-in';
import { textLink } from './text-link';

export function SignInForm({ startWithCode = false }: { startWithCode?: boolean }) {
  const { api, session } = useServices();
  const [step, setStep] = useState<'password' | 'code'>(startWithCode ? 'code' : 'password');
  useGoOnWhenSignedIn();

  if (step === 'code') {
    return (
      <Form
        key="code"
        schema={secondFactorSchema}
        submitLabel="Verify"
        submit={async (body) => {
          session.adopt(await ok(api.POST('/v1/auth/login/mfa', { body })));
        }}
        describe={(error) =>
          isProblem(error, 'invalid_credentials')
            ? 'That code is not right. Codes change every 30 seconds, so try the current one.'
            : null
        }
        actions={
          <Button
            look="quiet"
            onClick={() => {
              setStep('password');
            }}
          >
            Start again
          </Button>
        }
      >
        <TextField
          name="code"
          label="Code from your authenticator app"
          hint="Lost your phone? Use one of your recovery codes."
          autoComplete="one-time-code"
          autoFocus
        />
        <CheckField name="trustDevice" label="Do not ask for a code on this device for 30 days" />
      </Form>
    );
  }
  return (
    <div className="grid gap-5">
      <Form
        key="password"
        schema={signInSchema}
        submitLabel="Sign in"
        submit={async (body) => {
          const result = await ok(api.POST('/v1/auth/login', { body }));
          if (result.status === 'mfa_required') setStep('code');
          else session.adopt(result);
        }}
        describe={(error) =>
          isProblem(error, 'invalid_credentials') ? 'The email address or the password is not right.' : null
        }
        actions={
          <Link href="/password/forgot" className={`${textLink} ml-auto`}>
            Forgot your password?
          </Link>
        }
      >
        <EmailField name="email" label="Email address" autoComplete="username" />
        <PasswordField name="password" label="Password" autoComplete="current-password" />
      </Form>
      <OtherWays />
    </div>
  );
}

/** Google and GitHub, where this installation is set up for them. */
export function OtherWays() {
  const { api, config } = useServices();
  const { data } = useQuery({
    queryKey: keys.signInOptions,
    queryFn: () => ok(api.GET('/v1/auth/options')),
    staleTime: Infinity,
  });
  if (!data || data.oauth.length === 0) return null;
  return (
    <div className="grid gap-3">
      <p className="flex items-center gap-3 text-ink-soft before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
        or
      </p>
      {data.oauth.map((provider) => (
        // A real link: the API sends the browser on to the provider.
        <a key={provider} href={`${config.apiUrl}/v1/auth/oauth/${provider}`} className={buttonClass({})}>
          <ProviderIcon provider={provider} />
          Continue with {providerNames[provider]}
        </a>
      ))}
    </div>
  );
}
