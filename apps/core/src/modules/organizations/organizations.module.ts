import { Module, type DynamicModule } from '@nestjs/common';

import { AttemptLimiter } from '../../platform/cache/attempt-limiter.js';
import { Cache } from '../../platform/cache/cache.js';
import type { ApiConfig, WorkerConfig } from '../../platform/config/config.js';
import { Keyring } from '../../platform/crypto/keyring.js';
import { CoreDb } from '../../platform/database/core-db.js';
import { Mailer } from '../../platform/email/mailer.js';
import { AccessModule } from '../access/index.js';
import { EntitlementsModule } from '../entitlements/index.js';
import { Invitations } from './application/invitations.js';
import { Members } from './application/members.js';
import { Organizations } from './application/organizations.js';
import { Settings } from './application/settings.js';
import { Teams } from './application/teams.js';
import {
  InvitationsController,
  MyInvitationsController,
  ReceivedInvitationsController,
} from './http/invitations.controller.js';
import { MembersController } from './http/members.controller.js';
import { OrganizationsController } from './http/organizations.controller.js';
import { SettingsController } from './http/settings.controller.js';
import { TeamsController } from './http/teams.controller.js';
import { InvitationEmail } from './worker/invitation-email.consumer.js';

@Module({})
export class OrganizationsModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: OrganizationsModule,
      imports: [AccessModule, EntitlementsModule],
      controllers: [
        OrganizationsController,
        SettingsController,
        MembersController,
        InvitationsController,
        MyInvitationsController,
        ReceivedInvitationsController,
        TeamsController,
      ],
      providers: [
        { provide: Keyring, useValue: new Keyring(config.APP_SECRET_KEYS) },
        { provide: AttemptLimiter, inject: [Cache], useFactory: (cache: Cache) => new AttemptLimiter(cache) },
        Invitations,
        Members,
        Organizations,
        Settings,
        Teams,
      ],
    };
  }
}

/** The worker side: invitation emails. */
@Module({})
export class OrganizationsWorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: OrganizationsWorkerModule,
      providers: [
        {
          provide: InvitationEmail,
          inject: [CoreDb],
          useFactory: (db: CoreDb) =>
            new InvitationEmail(
              db,
              new Keyring(config.APP_SECRET_KEYS),
              new Mailer({ url: config.SMTP_URL, from: config.MAIL_FROM }),
              config.WEB_URL,
            ),
        },
      ],
      exports: [InvitationEmail],
    };
  }
}
