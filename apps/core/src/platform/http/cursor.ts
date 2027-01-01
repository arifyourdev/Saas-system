import { z } from 'zod';

import { AppError } from '../errors/app-error.js';

/** Positions as PostgreSQL writes them. It refuses anything else with one of many errors, so it never gets to see it. */
const positions = {
  text: z.string().max(400),
  timestamptz: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-](0\d|1[0-5])(:\d\d)?$/),
  date: z.union([z.iso.date(), z.literal('infinity')]),
  int: z.string().regex(/^-?\d{1,9}$/),
  uuid: z.uuid(),
};
export type PositionType = keyof typeof positions;

export interface Cursor {
  position: string;
  id: string;
}

/** Where a page ended: its sort value and, for rows with an equal value, the ID. */
export function encodeCursor({ position, id }: Cursor): string {
  return Buffer.from(JSON.stringify({ position, id })).toString('base64url');
}

/** Refuses the cursor of a list that is sorted by something else, too. */
export function decodeCursor(cursor: string, type: PositionType): Cursor {
  const schema = z.object({ position: positions[type], id: z.uuid() });
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    throw new AppError('validation_failed', undefined, [{ path: 'cursor', message: 'Invalid cursor' }]);
  }
}
