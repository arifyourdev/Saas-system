import { z } from 'zod';

/** Text that may be empty. Spaces around it are cut off after counting, because clients see the limit for what they send. */
export const optionalText = (max: number) => z.string().max(max).trim();

/** Text that says something. The pattern tells that in the API description. */
export const text = (max: number) => optionalText(max).min(1).meta({ pattern: '\\S' });
