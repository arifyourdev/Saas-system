'use client';

import {
  completeRegistrationSchema,
  registerSchema,
  resetPasswordSchema,
  forgotPasswordSchema,
} from '@saas/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ok } from '@/api/client';
import { isProblem } from '@/api/problem';
import { useLinkToken } from '@/lib/navigation';
import { useServices } from '@/services';
import { ButtonLink } from '@/ui/button';
import { EmailField, PasswordField, TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Notice } from '@/ui/notice';
import { OtherWays } from './sign-in-form';

const passwordHint = 'At least 12 characters. A few unrelated words are strong and easy to remember.';

/** Says the same whether or not the address is known here, as the API does. */
function CheckYourEmail({ address, children }: { address: string; children: string }) {
  return (
    <Notice tone="good" announce>
      We sent an email to <strong className="wrap-anywhere">{address}</strong>. {children}
    </Notice>
  );
}

export function RegisterForm({ email }: { email?: string }) {
  const { api } = useServices();
  const [sentTo, setSentTo] = useState<string | null>(null);
  if (sentTo) {
    return (
      <CheckYourEmail address={sentTo}>Open the link in it to choose your name and password.</CheckYourEmail>
    );
  }
  return (
    <div className="grid gap-5">
      <Form
        schema={registerSchema}
        submitLabel="Create account"
        submit={async (body) => {
          await ok(api.POST('/v1/auth/register', { body }));
          setSentTo(body.email);
        }}
      >
        <EmailField
          name="email"
          label="Email address"
          hint="We send you a link to finish."
          autoComplete="email"
          defaultValue={email}
        />
      </Form>
      <OtherWays />
    </div>
  );
}

export function ForgotPasswordForm() {
  const { api } = useServices();
  const [sentTo, setSentTo] = useState<string | null>(null);
  if (sentTo) {
    return (
      <CheckYourEmail address={sentTo}>
        If there is an account for it, the email has a link for a new password.
      </CheckYourEmail>
    );
  }
  return (
    <Form
      schema={forgotPasswordSchema}
      submitLabel="Email me a link"
      submit={async (body) => {
        await ok(api.POST('/v1/auth/password/forgot', { body }));
        setSentTo(body.email);
      }}
    >
      <EmailField name="email" label="Email address" autoComplete="email" />
    </Form>
  );
}

export function CompleteRegistrationForm() {
  const { api, session } = useServices();
  const router = useRouter();
  const token = useLinkToken();
  if (token === undefined) return null;
  if (token === null) return <UsedLink href="/register" action="Get a new link" />;
  return (
    <Form
      schema={completeRegistrationSchema}
      prepare={(values) => ({ ...values, token })}
      submitLabel="Create account"
      submit={async (body) => {
        session.adopt(await ok(api.POST('/v1/auth/register/complete', { body })));
        router.replace('/start');
      }}
      describe={(error) =>
        isProblem(error, 'invalid_link')
          ? 'This link was already used or is too old. Ask for a new one.'
          : null
      }
    >
      <TextField name="displayName" label="Your name" hint="As your team knows you." autoComplete="name" />
      <PasswordField name="password" label="Password" hint={passwordHint} autoComplete="new-password" />
    </Form>
  );
}

export function ResetPasswordForm() {
  const { api } = useServices();
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <Notice tone="good" announce action={<ButtonLink href="/login">Sign in</ButtonLink>}>
        Your password is changed. You were signed out everywhere.
      </Notice>
    );
  }
  if (token === undefined) return null;
  if (token === null) return <UsedLink href="/password/forgot" action="Get a new link" />;
  return (
    <Form
      schema={resetPasswordSchema}
      prepare={(values) => ({ ...values, token })}
      submitLabel="Change password"
      submit={async (body) => {
        await ok(api.POST('/v1/auth/password/reset', { body }));
        setDone(true);
      }}
      describe={(error) =>
        isProblem(error, 'invalid_link')
          ? 'This link was already used or is too old. Ask for a new one.'
          : null
      }
    >
      <PasswordField name="password" label="New password" hint={passwordHint} autoComplete="new-password" />
    </Form>
  );
}

export function UsedLink({ href, action }: { href: string; action: string }) {
  return (
    <Notice tone="warn" action={<ButtonLink href={href}>{action}</ButtonLink>}>
      This link is not complete. Open it from the email again, or ask for a new one.
    </Notice>
  );
}
