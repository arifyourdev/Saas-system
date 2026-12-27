import { Module } from '@nestjs/common';

import { ListPlans } from './application/list-plans.js';
import { PlansController } from './http/plans.controller.js';

@Module({ controllers: [PlansController], providers: [ListPlans] })
export class BillingModule {}
