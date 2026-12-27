import { z } from 'zod';

import { AppError } from '../errors/app-error.js';

const cursorSchema = z.object({ position: z.string().regex(/^[\d\-: .+]{1,40}$/), id: z.uuid() });
export type Cursor = z.infer<typeof cursorSchema>;

/** Where a page ended: its sort value and, for rows with an equal value, the ID. */
export function encodeCursor({ position, id }: Cursor): string {
  return Buffer.from(JSON.stringify({ position, id })).toString('base64url');
}

export function decodeCursor(cursor: string): Cursor {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    throw new AppError('validation_failed', undefined, [{ path: 'cursor', message: 'Invalid cursor' }]);
  }
}
