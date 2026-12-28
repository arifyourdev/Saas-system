import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  authorizationUrlSchema,
  changeNameSchema,
  changePasswordSchema,
  confirmTotpSchema,
  loginHistorySchema,
  oauthProviderSchema,
  pageQuerySchema,
  profileSchema,
  reauthenticateSchema,
  recoveryCodesSchema,
  sessionListSchema,
  totpSetupSchema,
  type OAuthProviderName,
  type PageQuery,
} from '@saas/contracts';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';

import { AppError } from '../../../platform/errors/app-error.js';
import { CurrentUser, SignedIn, type Principal } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Accounts } from '../application/accounts.js';
import { LoginHistory } from '../application/login-history.js';
import { OAuth } from '../application/oauth.js';
import { SecondFactor } from '../application/second-factor.js';
import { Sessions } from '../application/sessions.js';
import { SignIn } from '../application/sign-in.js';
import { deviceName } from '../domain/device-name.js';
import { Cookies } from './cookies.js';

const accepted = { status: 'accepted' } as const;
const sessionParams = z.object({ sessionId: z.uuid() });
const providerParams = z.object({ provider: oauthProviderSchema });

/** A person's own account. Every method works on the caller only: none accepts a user ID. */
@ApiTags('My account')
@SignedIn()
@Controller('me')
export class MeController {
  constructor(
    private readonly accounts: Accounts,
    private readonly sessions: Sessions,
    private readonly signIn: SignIn,
    private readonly secondFactor: SecondFactor,
    private readonly oauth: OAuth,
    private readonly history: LoginHistory,
    private readonly cookies: Cookies,
  ) {}

  @Get()
  @Endpoint({ summary: 'Your profile and how you sign in', response: profileSchema })
  async profile(@CurrentUser() user: Principal) {
    const row = await this.accounts.profile(user.userId);
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      hasPassword: row.has_password,
      mfaEnabled: row.mfa_enabled,
      recoveryCodesLeft: Number(row.codes_left),
      identities: row.identities,
    };
  }

  @Put('name')
  @Endpoint({ summary: 'Change your name', response: profileSchema })
  async changeName(
    @CurrentUser() user: Principal,
    @Body({ schema: changeNameSchema }) body: z.infer<typeof changeNameSchema>,
  ) {
    await this.accounts.rename(user.userId, body.displayName);
    return await this.profile(user);
  }

  @Post('reauthenticate')
  @Endpoint({
    summary: 'Confirm it is you. Sensitive changes need this within the last 10 minutes',
    response: acceptedSchema,
  })
  async reauthenticate(
    @CurrentUser() user: Principal,
    @Body({ schema: reauthenticateSchema }) body: z.infer<typeof reauthenticateSchema>,
  ) {
    await this.signIn.reauthenticate(user, body);
    return accepted;
  }

  @Put('password')
  @Endpoint({ summary: 'Set or change your password. Ends your other sessions', response: acceptedSchema })
  async changePassword(
    @CurrentUser() user: Principal,
    @Body({ schema: changePasswordSchema }) body: z.infer<typeof changePasswordSchema>,
  ) {
    await this.accounts.changePassword(user, body.password);
    return accepted;
  }

  @Get('sessions')
  @Endpoint({ summary: 'Where you are signed in', response: sessionListSchema })
  async listSessions(@CurrentUser() user: Principal) {
    const rows = await this.sessions.list(user.userId);
    return {
      data: rows.map((row) => ({
        id: row.id,
        current: row.id === user.sessionId,
        device: row.device ?? 'Unknown device',
        ip: row.ip,
        createdAt: row.created_at.toISOString(),
        lastSeenAt: row.last_seen_at.toISOString(),
      })),
    };
  }

  @Delete('sessions/:sessionId')
  @Endpoint({ summary: 'Sign out one session', response: acceptedSchema })
  async endSession(
    @CurrentUser() user: Principal,
    @Param({ schema: sessionParams }) params: z.infer<typeof sessionParams>,
  ) {
    if ((await this.sessions.end(user.userId, 'user', { only: params.sessionId })) === 0)
      throw new AppError('not_found');
    return accepted;
  }

  @Delete('sessions')
  @Endpoint({ summary: 'Sign out every session except this one', response: acceptedSchema })
  async endOtherSessions(@CurrentUser() user: Principal) {
    await this.sessions.end(user.userId, 'user', { except: user.sessionId });
    return accepted;
  }

  @Get('login-history')
  @Endpoint({ summary: 'Your sign-ins and failed attempts, newest first', response: loginHistorySchema })
  async loginHistory(@CurrentUser() user: Principal, @Query({ schema: pageQuerySchema }) page: PageQuery) {
    const { rows, nextCursor } = await this.history.list(user.userId, page);
    return {
      data: rows.map((row) => ({
        id: row.id,
        occurredAt: row.occurred_at.toISOString(),
        outcome: row.outcome,
        method: row.method,
        ip: row.ip,
        device: deviceName(row.user_agent),
      })),
      nextCursor,
    };
  }

  @Post('mfa/totp')
  @Header('cache-control', 'no-store')
  @Endpoint({
    summary: 'Start two-step sign-in: get a secret for an authenticator app',
    response: totpSetupSchema,
    status: 201,
  })
  async setUpTotp(@CurrentUser() user: Principal) {
    const { email } = await this.accounts.profile(user.userId);
    return await this.secondFactor.setUp(user, email ?? '');
  }

  @Post('mfa/totp/confirm')
  @Header('cache-control', 'no-store')
  @Endpoint({
    summary: 'Turn two-step sign-in on. Shows the recovery codes once',
    response: recoveryCodesSchema,
  })
  async confirmTotp(
    @CurrentUser() user: Principal,
    @Body({ schema: confirmTotpSchema }) body: z.infer<typeof confirmTotpSchema>,
  ) {
    return { recoveryCodes: await this.secondFactor.confirm(user, body.code) };
  }

  @Delete('mfa/totp')
  @Endpoint({ summary: 'Turn two-step sign-in off', response: acceptedSchema })
  async disableTotp(@CurrentUser() user: Principal) {
    await this.secondFactor.disable(user);
    return accepted;
  }

  @Post('mfa/recovery-codes')
  @Header('cache-control', 'no-store')
  @Endpoint({ summary: 'Replace your recovery codes', response: recoveryCodesSchema, status: 201 })
  async renewRecoveryCodes(@CurrentUser() user: Principal) {
    return { recoveryCodes: await this.secondFactor.renewRecoveryCodes(user) };
  }

  @Post('identities/:provider')
  @Endpoint({
    summary: 'Get the address to open to add Google or GitHub sign-in',
    response: authorizationUrlSchema,
  })
  async linkIdentity(
    @CurrentUser() user: Principal,
    @Param({ schema: providerParams }) params: { provider: OAuthProviderName },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { url, flow } = await this.oauth.beginLink(user, params.provider);
    this.cookies.setOAuthFlow(reply, flow);
    return { url };
  }

  @Delete('identities/:provider')
  @Endpoint({ summary: 'Remove Google or GitHub sign-in', response: acceptedSchema })
  async unlinkIdentity(
    @CurrentUser() user: Principal,
    @Param({ schema: providerParams }) params: { provider: OAuthProviderName },
  ) {
    await this.oauth.unlink(user, params.provider);
    return accepted;
  }
}
