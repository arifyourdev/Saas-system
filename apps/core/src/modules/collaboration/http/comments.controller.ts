import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  commentListSchema,
  commentSchema,
  pageQuerySchema,
  writeCommentSchema,
  type PageQuery,
  type WriteComment,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { Comments } from '../application/comments.js';

const taskParams = z.object({ orgId: z.uuid(), taskId: z.uuid() });
const commentParams = taskParams.extend({ commentId: z.uuid() });
type TaskParams = z.infer<typeof taskParams>;
type CommentParams = z.infer<typeof commentParams>;

@ApiTags('Comments')
@Controller('orgs/:orgId/tasks/:taskId/comments')
export class CommentsController {
  constructor(private readonly comments: Comments) {}

  @Get()
  @Requires('org.read')
  @Endpoint({ summary: 'List comments, the oldest first', response: commentListSchema })
  list(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.comments.list(access, taskId, page);
  }

  @Post()
  @Requires('org.read')
  @Endpoint({ summary: 'Write a comment', response: commentSchema, status: 201 })
  create(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @Body({ schema: writeCommentSchema }) body: WriteComment,
  ) {
    return this.comments.create(access, taskId, body);
  }

  @Patch(':commentId')
  @Requires('org.read')
  @Endpoint({ summary: 'Edit your comment. Send the version in If-Match', response: commentSchema })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: commentParams }) { taskId, commentId }: CommentParams,
    @IfMatch() version: number,
    @Body({ schema: writeCommentSchema }) body: WriteComment,
  ) {
    return this.comments.update(access, taskId, commentId, version, body);
  }

  @Delete(':commentId')
  @Requires('org.read')
  @Endpoint({ summary: 'Delete your comment, or as a moderator any', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: commentParams }) { taskId, commentId }: CommentParams,
  ) {
    await this.comments.remove(access, taskId, commentId);
    return { status: 'accepted' } as const;
  }
}
