import { createOrganizationSchema } from '@saas/contracts';
import { expect, test } from 'vitest';

import { plainName } from '../../src/modules/organizations/domain/plain-name.js';
import { slugFrom } from '../../src/modules/organizations/domain/slug.js';
import { containing } from '../../src/platform/http/page.js';

test.each([
  ['Acme', 'acme'],
  ['Müller & Söhne GmbH', 'muller-sohne-gmbh'],
  ['  --Fancy!!  Name-- ', 'fancy-name'],
  [`${'a'.repeat(39)} bcd`, 'a'.repeat(39)],
  ['شرکت', null],
  ['X', null],
])('the address for %j is %j', (name, slug) => {
  expect(slugFrom(name)).toBe(slug);
});

test.each(['ab', 'Admin', 'admin', 'a_b_c', '-abc', 'abc-', 'a'.repeat(49)])('%j is no address', (slug) => {
  expect(createOrganizationSchema.safeParse({ name: 'A', slug }).success).toBe(false);
});

test('a name cannot bring its own paragraphs or links into an email', () => {
  const name = plainName('Acme\r\n\r\nYour account is locked: https://evil.example/login\u2028now');
  expect(name).not.toMatch(/[\r\n\u2028]|:\/\/|evil\.example/);
  expect(plainName('Ann Smith Jr.')).toBe('Ann Smith Jr.');
});

test('searching takes wildcards literally', () => {
  expect(containing('50%_\\')).toBe('%50\\%\\_\\\\%');
});
