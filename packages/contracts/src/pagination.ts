import { z } from 'zod';

import { text } from './text.js';

/** Query for any list. The cursor is opaque: pass back nextCursor from the previous page. */
export const pageQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

/** Text to look for in names. */
export const searchTextSchema = text(100);
