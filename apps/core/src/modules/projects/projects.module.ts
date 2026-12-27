import { Module } from '@nestjs/common';

import { AccessModule } from '../access/index.js';
import { EntitlementsModule } from '../entitlements/index.js';
import { Milestones } from './application/milestones.js';
import { ProjectMembers } from './application/project-members.js';
import { Projects } from './application/projects.js';
import { MilestonesController } from './http/milestones.controller.js';
import { ProjectsController } from './http/projects.controller.js';
import { ReleaseLead } from './worker/release-lead.consumer.js';

@Module({
  imports: [AccessModule, EntitlementsModule],
  controllers: [ProjectsController, MilestonesController],
  providers: [Projects, ProjectMembers, Milestones],
})
export class ProjectsModule {}

/** The worker side: projects whose lead left. */
@Module({ providers: [ReleaseLead], exports: [ReleaseLead] })
export class ProjectsWorkerModule {}
