import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  boardQuerySchema,
  boardSchema,
  createTaskSchema,
  moveTaskSchema,
  pageQuerySchema,
  projectActivityListSchema,
  projectSummarySchema,
  taskActivityListSchema,
  taskDetailSchema,
  taskListSchema,
  taskQuerySchema,
  updateTaskSchema,
  type BoardQuery,
  type CreateTask,
  type MoveTask,
  type PageQuery,
  type TaskQuery,
  type UpdateTask,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { CanWait } from '../../../platform/http/pressure.js';
import { TaskHistory } from '../application/activity.js';
import { Boards } from '../application/board.js';
import { Summaries } from '../application/summary.js';
import { TaskLinks } from '../application/task-links.js';
import { Tasks } from '../application/tasks.js';

const accepted = { status: 'accepted' } as const;
const projectParams = z.object({ orgId: z.uuid(), projectId: z.uuid() });
const taskParams = z.object({ orgId: z.uuid(), taskId: z.uuid() });
const labelParams = taskParams.extend({ labelId: z.uuid() });
const blockerParams = taskParams.extend({ blockerId: z.uuid() });
type TaskParams = z.infer<typeof taskParams>;

/**
 * `org.read` only opens the door. What someone may do depends on the project, so each use case asks for that
 * itself.
 */
@ApiTags('Tasks')
@Controller('orgs/:orgId')
export class TasksController {
  constructor(
    private readonly tasks: Tasks,
    private readonly boards: Boards,
    private readonly summaries: Summaries,
    private readonly links: TaskLinks,
    private readonly history: TaskHistory,
  ) {}

  @Get('tasks')
  @Requires('org.read')
  @Endpoint({ summary: 'Find tasks in all projects you can see', response: taskListSchema })
  list(@CurrentAccess() access: OrgAccess, @Query({ schema: taskQuerySchema }) query: TaskQuery) {
    return this.tasks.list(access, query);
  }

  @Post('projects/:projectId/tasks')
  @Requires('org.read')
  @Endpoint({ summary: 'Create a task or subtask', response: taskDetailSchema, status: 201 })
  create(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: z.infer<typeof projectParams>,
    @Body({ schema: createTaskSchema }) body: CreateTask,
  ) {
    return this.tasks.create(access, projectId, body);
  }

  @Get('projects/:projectId/board')
  @Requires('org.read')
  @Endpoint({ summary: 'Read the board: each column with its first tasks', response: boardSchema })
  board(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: z.infer<typeof projectParams>,
    @Query({ schema: boardQuerySchema }) query: BoardQuery,
  ) {
    return this.boards.read(access, projectId, query);
  }

  @CanWait()
  @Get('projects/:projectId/summary')
  @Requires('org.read')
  @Endpoint({
    summary: 'Count the tasks of a project, by status, priority, person and week',
    response: projectSummarySchema,
  })
  summary(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: z.infer<typeof projectParams>,
  ) {
    return this.summaries.read(access, projectId);
  }

  @CanWait()
  @Get('projects/:projectId/activity')
  @Requires('org.read')
  @Endpoint({ summary: 'What happened in a project, the latest first', response: projectActivityListSchema })
  projectActivity(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: projectParams }) { projectId }: z.infer<typeof projectParams>,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.history.listOfProject(access, projectId, page);
  }

  @Get('tasks/:taskId')
  @Requires('org.read')
  @Endpoint({ summary: 'Read one task', response: taskDetailSchema })
  read(@CurrentAccess() access: OrgAccess, @Param({ schema: taskParams }) { taskId }: TaskParams) {
    return this.tasks.read(access, taskId);
  }

  @Patch('tasks/:taskId')
  @Requires('org.read')
  @Endpoint({ summary: 'Change a task. Send the version in If-Match', response: taskDetailSchema })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @IfMatch() version: number,
    @Body({ schema: updateTaskSchema }) body: UpdateTask,
  ) {
    return this.tasks.update(access, taskId, version, body);
  }

  @Delete('tasks/:taskId')
  @Requires('org.read')
  @Endpoint({ summary: 'Delete a task and its subtasks', response: acceptedSchema })
  async remove(@CurrentAccess() access: OrgAccess, @Param({ schema: taskParams }) { taskId }: TaskParams) {
    await this.tasks.remove(access, taskId);
    return accepted;
  }

  @Post('tasks/:taskId/move')
  @Requires('org.read')
  @Endpoint({ summary: 'Change the status, or the position in a column', response: taskDetailSchema })
  move(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @Body({ schema: moveTaskSchema }) body: MoveTask,
  ) {
    return this.boards.move(access, taskId, body);
  }

  @Get('tasks/:taskId/activity')
  @Requires('org.read')
  @Endpoint({ summary: 'What happened to a task, the newest first', response: taskActivityListSchema })
  activity(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: taskParams }) { taskId }: TaskParams,
    @Query({ schema: pageQuerySchema }) page: PageQuery,
  ) {
    return this.history.list(access, taskId, page);
  }

  @Put('tasks/:taskId/labels/:labelId')
  @Requires('org.read')
  @Endpoint({ summary: 'Put a label on a task', response: taskDetailSchema })
  addLabel(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: labelParams }) { taskId, labelId }: z.infer<typeof labelParams>,
  ) {
    return this.links.addLabel(access, taskId, labelId);
  }

  @Delete('tasks/:taskId/labels/:labelId')
  @Requires('org.read')
  @Endpoint({ summary: 'Take a label off a task', response: acceptedSchema })
  async removeLabel(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: labelParams }) { taskId, labelId }: z.infer<typeof labelParams>,
  ) {
    await this.links.removeLabel(access, taskId, labelId);
    return accepted;
  }

  @Put('tasks/:taskId/blockers/:blockerId')
  @Requires('org.read')
  @Endpoint({ summary: 'Say that another task must be finished first', response: taskDetailSchema })
  addBlocker(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: blockerParams }) { taskId, blockerId }: z.infer<typeof blockerParams>,
  ) {
    return this.links.addBlocker(access, taskId, blockerId);
  }

  @Delete('tasks/:taskId/blockers/:blockerId')
  @Requires('org.read')
  @Endpoint({ summary: 'Remove a dependency', response: acceptedSchema })
  async removeBlocker(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: blockerParams }) { taskId, blockerId }: z.infer<typeof blockerParams>,
  ) {
    await this.links.removeBlocker(access, taskId, blockerId);
    return accepted;
  }

  @Put('tasks/:taskId/watch')
  @Requires('org.read')
  @Endpoint({ summary: 'Follow a task yourself', response: acceptedSchema })
  async watch(@CurrentAccess() access: OrgAccess, @Param({ schema: taskParams }) { taskId }: TaskParams) {
    await this.links.watch(access, taskId);
    return accepted;
  }

  @Delete('tasks/:taskId/watch')
  @Requires('org.read')
  @Endpoint({ summary: 'Stop following a task', response: acceptedSchema })
  async unwatch(@CurrentAccess() access: OrgAccess, @Param({ schema: taskParams }) { taskId }: TaskParams) {
    await this.links.unwatch(access, taskId);
    return accepted;
  }
}
