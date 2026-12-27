import { expect, test } from 'vitest';

import { workContext } from '../../src/platform/context/work-context.js';
import { createLogger } from '../../src/platform/logging/logger.js';

function capture(write: (logger: ReturnType<typeof createLogger>) => void): string {
  let output = '';
  write(createLogger('test', 'info', { write: (line: string) => (output += line) }));
  return output;
}

test('hides secrets, also when nested', () => {
  const line = capture((logger) => {
    logger.info({ password: 's3cret', req: { headers: { authorization: 's3cret', cookie: 's3cret' } } }, 'x');
  });
  expect(line).not.toContain('s3cret');
});

test('drops the row values that PostgreSQL adds to an error', () => {
  const err = Object.assign(new Error('duplicate key'), {
    code: '23505',
    constraint: 'users_email_key',
    detail: 'Key (email)=(ann@example.com) already exists.',
  });
  const line = capture((logger) => {
    logger.error({ err }, 'x');
  });
  expect(line).toContain('users_email_key');
  expect(line).not.toContain('ann@example.com');
});

test('adds the request to every line written while handling it', () => {
  const line = capture((logger) => {
    workContext.run({ requestId: 'r1', orgId: 'o1' }, () => {
      logger.info('x');
    });
  });
  expect(JSON.parse(line)).toMatchObject({ requestId: 'r1', orgId: 'o1' });
});
