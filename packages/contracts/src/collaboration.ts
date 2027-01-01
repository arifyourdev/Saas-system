import { z } from 'zod';

import { personSchema } from './projects.js';
import { optionalText, text } from './text.js';

export const commentSchema = z
  .object({
    id: z.uuid(),
    author: personSchema,
    /** Markdown, as written. Whoever displays it must make it safe. */
    body: z.string(),
    mentions: z.array(personSchema),
    createdAt: z.iso.datetime(),
    editedAt: z.iso.datetime().nullable(),
    version: z.number().int(),
  })
  .meta({ id: 'Comment' });
export type Comment = z.infer<typeof commentSchema>;
export const commentListSchema = z
  .object({ data: z.array(commentSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'CommentList' });

export const writeCommentSchema = z.strictObject({
  body: text(20_000),
  /** Everyone named must be able to see the project. */
  mentionedUserIds: z.array(z.uuid()).max(20).default([]),
});
export type WriteComment = z.infer<typeof writeCommentSchema>;

export const maxFileBytes = 100 * 1024 * 1024;
/** Kinds that run when someone double-clicks them. */
const runnable = /\.(exe|com|scr|pif|msi|msix|bat|cmd|ps1|vbs|vbe|wsf|hta|cpl|lnk|reg|jar)\s*$/i;

export const attachmentSchema = z
  .object({
    id: z.uuid(),
    fileName: z.string(),
    contentType: z.string(),
    sizeBytes: z.number().int(),
    /** pending until it is uploaded and scanned. Only clean files can be downloaded. */
    scanStatus: z.enum(['pending', 'clean', 'infected', 'failed']),
    uploadedBy: personSchema,
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'Attachment' });
export type Attachment = z.infer<typeof attachmentSchema>;
export const attachmentListSchema = z
  .object({ data: z.array(attachmentSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'AttachmentList' });

export const createAttachmentSchema = z.strictObject({
  fileName: optionalText(255)
    .min(1)
    // Slashes and control characters break paths and headers. The rest reverse text, so that "gpj.exe" reads "exe.jpg".
    // Without \p{Cc}, which many programs that read our API description do not know.
    .regex(
      // eslint-disable-next-line no-control-regex -- to refuse them
      /^[^/\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+$/,
      'Contains characters that a file name cannot have',
    )
    .refine((name) => !runnable.test(name), 'Programs cannot be attached'),
  contentType: z
    .string()
    .max(127)
    .regex(/^[\w.+-]+\/[\w.+-]+$/, 'Expected a type such as image/png')
    .default('application/octet-stream'),
  sizeBytes: z.number().int().min(1).max(maxFileBytes),
});
export type CreateAttachment = z.infer<typeof createAttachmentSchema>;

export const uploadSchema = z
  .object({
    attachment: attachmentSchema,
    /** Send a multipart/form-data POST to the url: these fields first, then the file as `file`. */
    upload: z.object({
      url: z.string(),
      fields: z.record(z.string(), z.string()),
      expiresAt: z.iso.datetime(),
    }),
  })
  .meta({ id: 'Upload' });
export type Upload = z.infer<typeof uploadSchema>;

export const downloadSchema = z
  .object({ url: z.string(), expiresAt: z.iso.datetime() })
  .meta({ id: 'Download' });
export type Download = z.infer<typeof downloadSchema>;
