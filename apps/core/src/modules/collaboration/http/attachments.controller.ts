import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  attachmentListSchema,
  attachmentSchema,
  createAttachmentSchema,
  downloadSchema,
  pageQuerySchema,
  uploadSchema,
  type CreateAttachment,
  type PageQuery,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Attachments } from '../application/attachments.js';

const taskParams = z.object({ orgId: z.uuid(), taskId: z.uuid() });
const attachmentParams = taskParams.extend({ attachmentId: z.uuid() });
type TaskParams = z.infer<typeof taskParams>;
type AttachmentParams = z.infer<typeof attachmentParams>;

@ApiTags('Attachments')
@Controller('orgs/:orgId/tasks/:taskId/attachments')
export class AttachmentsController {
  constructor(private readonly attachments: Attachments) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'List files, the newest first', response: attachmentListSchema })
  list(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.attachments.list(access, taskId, page);
  }

  @Post()
  @Requires('org.read')
  @Endpoint({
    summary: 'Announce a file and get an address to send it to',
    response: uploadSchema,
    status: 201,
  })
  create(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @Body({ schema: createAttachmentSchema }) body: CreateAttachment,
  ) {
    return this.attachments.create(access, taskId, body);
  }

  @Post(':attachmentId/complete')
  @Requires('org.read')
  @Endpoint({ summary: 'Say that the upload is finished, so it gets scanned', response: attachmentSchema })
  complete(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: attachmentParams }) { taskId, attachmentId }: AttachmentParams,
  ) {
    return this.attachments.complete(access, taskId, attachmentId);
  }

  @Get(':attachmentId/download')
  @Requires('org.read')
  @Endpoint({ summary: 'Get an address to download a clean file, for 5 minutes', response: downloadSchema })
  download(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: attachmentParams }) { taskId, attachmentId }: AttachmentParams,
  ) {
    return this.attachments.download(access, taskId, attachmentId);
  }

  @Delete(':attachmentId')
  @Requires('org.read')
  @Endpoint({ summary: 'Delete your file, or as a moderator any', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: attachmentParams }) { taskId, attachmentId }: AttachmentParams,
  ) {
    await this.attachments.remove(access, taskId, attachmentId);
    return { status: 'accepted' } as const;
  }
}
