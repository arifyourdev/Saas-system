import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { planListSchema, type PlanList } from '@saas/contracts';

import { Endpoint } from '../../../platform/http/endpoint.js';
import { Public } from '../../../platform/http/access.js';
import { ListPlans } from '../application/list-plans.js';

@ApiTags('Billing')
@Controller('plans')
export class PlansController {
  constructor(private readonly listPlans: ListPlans) {}

  @Get()
  @Public()
  @Header('cache-control', 'public, max-age=300')
  @Endpoint({ summary: 'List the plans on offer and their limits', response: planListSchema })
  list(): Promise<PlanList> {
    return this.listPlans.execute();
  }
}
