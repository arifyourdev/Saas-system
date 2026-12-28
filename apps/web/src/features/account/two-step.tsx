'use client';

import { confirmTotpSchema } from '@saas/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Copy, Download } from 'lucide-react';
import { useState } from 'react';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { isProblem } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { useServices } from '@/services';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Notice } from '@/ui/notice';
import { Row } from '@/ui/page';
import { QrCode } from './qr-code';

interface Setup {
  secret: string;
  uri: string;
}

/** A code from an app, besides the password. Turned on only after the app has given a right code. */
export function TwoStep({ enabled, codesLeft }: { enabled: boolean; codesLeft: number }) {
  const { live } = useServices();
  const queryClient = useQueryClient();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const stopping = useOpen();
  const renewing = useOpen();

  /** Organizations that ask for it may open now, or close. */
  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: ['org'] });
    live.restart();
  };
  const start = useAction({ run: (api) => ok(api.POST('/v1/me/mfa/totp')), onDone: setSetup });
  const confirm = useAction({
    run: (api, body: { code: string }) => ok(api.POST('/v1/me/mfa/totp/confirm', { body })),
    stale: [keys.me],
    onDone: ({ recoveryCodes }) => {
      setSetup(null);
      setCodes(recoveryCodes);
      changed();
    },
    quiet: true,
  });
  const renew = useAction({
    run: (api) => ok(api.POST('/v1/me/mfa/recovery-codes')),
    stale: [keys.me],
    onDone: ({ recoveryCodes }) => {
      renewing.close();
      setCodes(recoveryCodes);
    },
  });
  const stop = useAction({
    run: (api) => ok(api.DELETE('/v1/me/mfa/totp')),
    stale: [keys.me],
    done: 'Two-step sign-in is off',
    onDone: () => {
      stopping.close();
      changed();
    },
  });
  return (
    <Row className="py-3">
      <div className="grid min-w-0 flex-1 basis-60 gap-0.5">
        <span className="flex items-center gap-2 font-medium">
          Two-step sign-in
          {enabled ? <Badge tone="good">On</Badge> : null}
        </span>
        <span className="text-ink-soft">
          {enabled
            ? `${codesLeft} recovery ${codesLeft === 1 ? 'code' : 'codes'} left, for when you do not have your phone.`
            : 'Also asks for a code from an app on your phone. Someone who learns your password then still cannot get in.'}
        </span>
      </div>
      {enabled ? (
        <span className="flex flex-wrap gap-2">
          <Button size="sm" onClick={renewing.show}>
            New recovery codes
          </Button>
          <Button size="sm" onClick={stopping.show}>
            Turn off
          </Button>
        </span>
      ) : (
        <Button
          size="sm"
          look="primary"
          pending={start.isPending}
          onClick={() => {
            start.mutate();
          }}
        >
          Set up
        </Button>
      )}
      <Dialog
        open={setup !== null}
        onOpenChange={(open) => {
          if (!open) setSetup(null);
        }}
        title="Set up two-step sign-in"
        description="Scan this with an authenticator app, such as Google Authenticator, 1Password or Aegis."
      >
        {setup ? (
          <div className="grid gap-4">
            <div className="justify-self-center rounded-lg border border-line p-1">
              <QrCode text={setup.uri} label="Code to scan with an authenticator app" />
            </div>
            <p className="text-ink-soft">
              Or enter this key by hand:{' '}
              <code className="font-mono text-ink wrap-anywhere">
                {setup.secret.replaceAll(/(.{4})(?=.)/g, '$1 ')}
              </code>
            </p>
            <Form
              schema={confirmTotpSchema}
              prepare={({ code }) => ({ code: String(code).replaceAll(/\s/g, '') })}
              submitLabel="Turn on"
              submit={confirm.mutateAsync}
              describe={(error) =>
                isProblem(error, 'invalid_credentials')
                  ? 'This code is not right. Codes change every 30 seconds, so take the newest one, and check that the clock of your phone is right.'
                  : null
              }
            >
              <TextField
                name="code"
                label="The 6 digits that the app shows now"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
              />
            </Form>
          </div>
        ) : null}
      </Dialog>
      <Dialog
        open={codes !== null}
        onOpenChange={(open) => {
          if (!open) setCodes(null);
        }}
        title="Keep these recovery codes"
        description="Each one works once in place of a code from the app. They are shown only now."
      >
        {codes ? (
          <RecoveryCodes
            codes={codes}
            onDone={() => {
              setCodes(null);
            }}
          />
        ) : null}
      </Dialog>
      <Confirm
        {...renewing}
        title="Make new recovery codes?"
        confirmLabel="Make new codes"
        pending={renew.isPending}
        onConfirm={() => {
          renew.mutate();
        }}
      >
        <p>The codes you have now stop working.</p>
      </Confirm>
      <Confirm
        {...stopping}
        title="Turn off two-step sign-in?"
        confirmLabel="Turn off"
        danger
        pending={stop.isPending}
        onConfirm={() => {
          stop.mutate();
        }}
      >
        <p>
          Your password alone is then enough to sign in. Organizations that require two steps will be closed
          to you.
        </p>
      </Confirm>
    </Row>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { toasts } = useServices();
  const text = codes.join('\n');
  return (
    <div className="grid gap-4">
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-md bg-sunken p-4 font-mono">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <Notice tone="warn">Without your phone and without these codes nobody can let you back in.</Notice>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            navigator.clipboard.writeText(text).then(
              () => {
                toasts.good('Copied');
              },
              () => {
                toasts.bad('This browser does not allow copying. Select the codes and copy them yourself.');
              },
            );
          }}
        >
          <Copy aria-hidden />
          Copy
        </Button>
        <Button
          onClick={() => {
            const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'recovery-codes.txt';
            link.click();
            URL.revokeObjectURL(url);
          }}
        >
          <Download aria-hidden />
          Download
        </Button>
        <Button look="primary" className="ml-auto" onClick={onDone}>
          I have kept them
        </Button>
      </div>
    </div>
  );
}
