import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  notificationListSchema,
  notificationQuerySchema,
  notificationTypeSchema,
  preferenceListSchema,
  preferenceSchema,
  readAllSchema,
  setPreferenceSchema,
  unreadCountSchema,
  type NotificationQuery,
  type ReadAll,
  type SetPreference,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Notifications } from '../application/notifications.js';
import { Preferences } from '../application/preferences.js';

const accepted = { status: 'accepted' } as const;
const notificationParams = z.object({ orgId: z.uuid(), notificationId: z.uuid() });
type NotificationParams = z.infer<typeof notificationParams>;
const preferenceParams = z.object({ orgId: z.uuid(), type: notificationTypeSchema });

/** Everything here is about the caller, so being a member is enough. */
@ApiTags('Notifications')
@Controller('orgs/:orgId')
export class NotificationsController {
  constructor(
    private readonly notifications: Notifications,
    private readonly preferences: Preferences,
  ) {}

  @Get('notifications')
  @Requires('org.read')
  @Endpoint({ summary: 'Your notifications, the newest first', response: notificationListSchema })
  list(
    @CurrentAccess() access: OrgAccess,
    @Query({ schema: notificationQuerySchema }) query: NotificationQuery,
  ) {
    return this.notifications.list(access, query);
  }

  @Get('notifications/unread-count')
  @Requires('org.read')
  @Endpoint({ summary: 'How many you have not read. Stops at 100', response: unreadCountSchema })
  countUnread(@CurrentAccess() access: OrgAccess) {
    return this.notifications.countUnread(access);
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @Requires('org.read')
  @Endpoint({ summary: 'Mark everything up to one notification as read', response: acceptedSchema })
  async readAll(@CurrentAccess() access: OrgAccess, @Body({ schema: readAllSchema }) { upTo }: ReadAll) {
    await this.notifications.readAll(access, upTo);
    return accepted;
  }

  @Put('notifications/:notificationId/read')
  @Requires('org.read')
  @Endpoint({ summary: 'Mark a notification as read', response: acceptedSchema })
  async read(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: notificationParams }) { notificationId }: NotificationParams,
  ) {
    await this.notifications.setRead(access, notificationId, true);
    return accepted;
  }

  @Delete('notifications/:notificationId/read')
  @Requires('org.read')
  @Endpoint({ summary: 'Mark a notification as unread', response: acceptedSchema })
  async unread(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: notificationParams }) { notificationId }: NotificationParams,
  ) {
    await this.notifications.setRead(access, notificationId, false);
    return accepted;
  }

  @Get('notification-preferences')
  @Requires('org.read')
  @Endpoint({ summary: 'What you are notified about here, and how', response: preferenceListSchema })
  listPreferences(@CurrentAccess() access: OrgAccess) {
    return this.preferences.list(access);
  }

  @Put('notification-preferences/:type')
  @Requires('org.read')
  @Endpoint({ summary: 'Choose how to hear about one kind of thing', response: preferenceSchema })
  setPreference(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: preferenceParams }) { type }: z.infer<typeof preferenceParams>,
    @Body({ schema: setPreferenceSchema }) body: SetPreference,
  ) {
    return this.preferences.set(access, type, body);
  }
}
