import type { z } from 'zod';

type Issue = z.core.$ZodRawIssue;

/** Zod explains problems to programmers. This is for people. A schema's own message comes first. */
export function explain(issue: Issue): string | undefined {
  switch (issue.code) {
    case 'invalid_type':
      return issue.expected === 'number' ? 'Enter a number' : 'Fill this in';
    case 'too_small':
      if (issue.origin === 'string') {
        return Number(issue.minimum) <= 1 ? 'Fill this in' : `Use at least ${issue.minimum} characters`;
      }
      return issue.origin === 'array' ? `Choose at least ${issue.minimum}` : `Enter ${issue.minimum} or more`;
    case 'too_big':
      if (issue.origin === 'string') return `Use at most ${issue.maximum} characters`;
      return issue.origin === 'array' ? `Choose at most ${issue.maximum}` : `Enter ${issue.maximum} or less`;
    case 'not_multiple_of':
      return 'Use fewer decimals';
    case 'invalid_format':
      if (issue.format === 'email') return 'Enter an email address such as ana@example.com';
      if (issue.format === 'date') return 'Enter a date';
      return undefined;
    default:
      return undefined;
  }
}
