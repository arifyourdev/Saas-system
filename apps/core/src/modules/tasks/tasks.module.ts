import { Module } from '@nestjs/common';

import { TaskHistory } from './application/activity.js';
import { Boards } from './application/board.js';
import { Labels } from './application/labels.js';
import { Summaries } from './application/summary.js';
import { TaskLinks } from './application/task-links.js';
import { Tasks } from './application/tasks.js';
import { Workflow } from './application/workflow.js';
import { LabelsController } from './http/labels.controller.js';
import { TasksController } from './http/tasks.controller.js';
import { WorkflowController } from './http/workflow.controller.js';
import { ReleaseWork } from './worker/release-work.consumer.js';

@Module({
  controllers: [TasksController, WorkflowController, LabelsController],
  providers: [Tasks, Boards, Summaries, TaskLinks, TaskHistory, Workflow, Labels],
})
export class TasksModule {}

/** The worker side: unassigns the work of people who left. */
@Module({ providers: [ReleaseWork], exports: [ReleaseWork] })
export class TasksWorkerModule {}
