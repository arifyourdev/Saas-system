import { Module, type DynamicModule } from '@nestjs/common';

import type { WorkerConfig } from '../../platform/config/config.js';
import { CoreDb } from '../../platform/database/core-db.js';
import { Mailer } from '../../platform/email/mailer.js';
import { Notifications } from './application/notifications.js';
import { Preferences } from './application/preferences.js';
import { NotificationsController } from './http/notifications.controller.js';
import { NotificationEmail } from './worker/notification-email.consumer.js';
import { Notify } from './worker/notify.consumer.js';

@Module({ controllers: [NotificationsController], providers: [Notifications, Preferences] })
export class NotificationsModule {}

/** The worker side: writes notifications and emails them. */
@Module({})
export class NotificationsWorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: NotificationsWorkerModule,
      providers: [
        Notify,
        {
          provide: NotificationEmail,
          inject: [CoreDb],
          useFactory: (db: CoreDb) =>
            new NotificationEmail(
              db,
              new Mailer({ url: config.SMTP_URL, from: config.MAIL_FROM }),
              config.WEB_URL,
              config.NOTIFICATION_EMAIL_DELAY_SECONDS,
            ),
        },
      ],
      exports: [Notify, NotificationEmail],
    };
  }
}
