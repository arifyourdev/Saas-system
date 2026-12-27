import { NotFoundException } from '@nestjs/common';
import { problemSchema } from '@saas/contracts';
import { describe, expect, test } from 'vitest';

import { AppError } from '../../src/platform/errors/app-error.js';
import { toProblem } from '../../src/platform/errors/problem.js';

const withCode = (code: string, message = 'private detail') => Object.assign(new Error(message), { code });

describe('toProblem', () => {
  test.each([
    ['our own error', new AppError('version_conflict'), 412, 'version_conflict'],
    ['unknown route', new NotFoundException(), 404, 'not_found'],
    ['malformed body', Object.assign(new Error('x'), { statusCode: 400 }), 400, 'malformed_request'],
    ['duplicate row', withCode('23505'), 409, 'conflict'],
    ['missing reference', withCode('23503'), 422, 'invalid_reference'],
    ['database rule', withCode('23514'), 422, 'rule_violated'],
    ['statement timeout', withCode('57014'), 503, 'unavailable'],
    ['database down', withCode('ECONNREFUSED'), 503, 'unavailable'],
    ['pool exhausted', new Error('timeout exceeded when trying to connect'), 503, 'unavailable'],
    // A policy refusing a row means our own check was missing. That is a fault, and must raise an alert.
    ['row-level security', withCode('42501'), 500, 'internal_error'],
    ['a bug', new TypeError('x is not a function'), 500, 'internal_error'],
    ['a thrown string', 'oops', 500, 'internal_error'],
  ])('%s', (_name, error, status, code) => {
    const problem = toProblem(error, 'req-1');
    expect(problem).toMatchObject({ status, code, requestId: 'req-1' });
    expect(problemSchema.parse(problem)).toEqual(problem);
    expect(JSON.stringify(problem)).not.toMatch(/private detail|not a function|oops/);
  });

  test('shows detail only from errors written for the client', () => {
    expect(toProblem(new AppError('conflict', 'That name is taken'), 'r').detail).toBe('That name is taken');
  });
});
