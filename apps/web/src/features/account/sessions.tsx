'use client';

import { useQuery } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import type { components } from '@/api/schema';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { formatMoment, toWords } from '@/lib/format';
import { useApi } from '@/services';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Loaded, More } from '@/ui/loaded';
import { Row, Rows, Section, Table } from '@/ui/page';
import { Ago } from '@/ui/time';

type SessionEntry = components['schemas']['SessionList']['data'][number];
type SignIn = components['schemas']['LoginHistory']['data'][number];

export function Sessions() {
  const api = useApi();
  const sessions = useQuery({
    queryKey: keys.sessions,
    queryFn: async () => (await ok(api.GET('/v1/me/sessions'))).data,
  });
  const endOthers = useAction({
    run: (client) => ok(client.DELETE('/v1/me/sessions')),
    stale: [keys.sessions],
    done: 'All other sessions are signed out',
  });
  return (
    <Section
      title="Where you are signed in"
      description="Sign out what you do not recognize, and then change your password."
      actions={
        sessions.data && sessions.data.length > 1 ? (
          <Button
            size="sm"
            pending={endOthers.isPending}
            onClick={() => {
              endOthers.mutate();
            }}
          >
            Sign out all others
          </Button>
        ) : null
      }
    >
      <Loaded query={sessions}>
        {(list) => (
          <Rows label="Sessions">
            {list.map((entry) => (
              <SessionRow key={entry.id} entry={entry} />
            ))}
          </Rows>
        )}
      </Loaded>
    </Section>
  );
}

function SessionRow({ entry: { id, current, device, ip, lastSeenAt } }: { entry: SessionEntry }) {
  const end = useAction({
    run: (api) => ok(api.DELETE('/v1/me/sessions/{sessionId}', { params: { path: { sessionId: id } } })),
    stale: [keys.sessions],
  });
  return (
    <Row className="py-2.5">
      <div className="grid min-w-0 flex-1 basis-60 gap-0.5">
        <span className="font-medium wrap-anywhere">{device}</span>
        <span className="text-ink-soft">
          {ip ? `${ip} · ` : null}
          {current ? (
            'In use now'
          ) : (
            <>
              Last used <Ago at={lastSeenAt} />
            </>
          )}
        </span>
      </div>
      {current ? (
        <Badge tone="brand">This session</Badge>
      ) : (
        <Button
          size="sm"
          aria-label={`Sign out ${device}`}
          pending={end.isPending}
          onClick={() => {
            end.mutate();
          }}
        >
          Sign out
        </Button>
      )}
    </Row>
  );
}

const outcomes: Record<string, string> = {
  success: 'Signed in',
  bad_password: 'Wrong password',
  mfa_failed: 'Wrong code',
  throttled: 'Stopped after too many tries',
  suspended: 'Refused, because the account is suspended',
  token_reuse: 'Signed out, because an old session was used again',
};
const methods: Record<string, string> = {
  password: 'Password',
  google: 'Google',
  github: 'GitHub',
  refresh: 'Session',
};

export function LoginHistory() {
  const history = useList<SignIn>(keys.loginHistory, (api, cursor) =>
    ok(api.GET('/v1/me/login-history', { params: { query: { cursor, limit: 10 } } })),
  );
  return (
    <Section title="Recent sign-ins" description="Also the attempts that failed.">
      <Loaded query={history}>
        {(list) => (
          <Table label="Recent sign-ins" head={['When', 'What', 'With', 'Where']}>
            {list.map(({ id, occurredAt, outcome, method, device, ip }) => (
              <tr key={id}>
                <td className="whitespace-nowrap">{formatMoment(occurredAt)}</td>
                <td className={outcome === 'success' ? '' : 'font-medium text-bad'}>
                  {outcomes[outcome] ?? toWords(outcome)}
                </td>
                <td>{methods[method] ?? toWords(method)}</td>
                <td className="min-w-48 text-ink-soft">
                  {device}
                  {ip ? `, ${ip}` : null}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Loaded>
      <More query={history} />
    </Section>
  );
}
