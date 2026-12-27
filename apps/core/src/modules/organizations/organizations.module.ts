import { Module } from '@nestjs/common';

import { AccessModule } from '../access/index.js';
import { Settings } from './application/settings.js';
import { SettingsController } from './http/settings.controller.js';

@Module({ imports: [AccessModule], controllers: [SettingsController], providers: [Settings] })
export class OrganizationsModule {}
