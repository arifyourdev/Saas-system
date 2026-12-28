import { z } from 'zod';

/** Typing the name takes a moment of thought, which is the point. */
export const closeSchema = (organization: string) =>
  z.strictObject({
    name: z
      .string()
      .refine((value) => value.trim() === organization, `This is not the same as ${organization}`),
  });
