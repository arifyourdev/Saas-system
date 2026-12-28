import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  accessTokenSchema,
  completeRegistrationSchema,
  forgotPasswordSchema,
  oauthProviderSchema,
  registerSchema,
  resetPasswordSchema,
  secondFactorSchema,
  signInOptionsSchema,
  signInResultSchema,
  signInSchema,
  type OAuthProviderName,
} from '@saas/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { AppError } from '../../../platform/errors/app-error.js';
import { Public } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { Accounts } from '../application/accounts.js';
import { OAuth, type OAuthResult } from '../application/oauth.js';
import { Sessions, type IssuedSession } from '../application/sessions.js';
import { SignIn } from '../application/sign-in.js';
import { IDENTITY_CONFIG, type IdentityConfig } from '../identity.config.js';
import { AccessTokens } from '../infrastructure/access-tokens.js';
import { Cookies } from './cookies.js';
import { OriginGuard } from './origin.guard.js';

const accepted = { status: 'accepted' } as const;
const providerParams = z.object({ provider: oauthProviderSchema });
const callbackQuery = z.object({
  code: z.string().max(2000).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(200).optional(),
});

@ApiTags('Sign-in')
@Public()
@UseGuards(OriginGuard)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly accounts: Accounts,
    private readonly signIn: SignIn,
    private readonly sessions: Sessions,
    private readonly oauth: OAuth,
    private readonly cookies: Cookies,
    @Inject(IDENTITY_CONFIG) private readonly config: IdentityConfig,
  ) {}

  @Post('register')
  @Endpoint({
    summary: 'Email a link to finish registering. The answer is the same for a registered address',
    response: acceptedSchema,
    status: 202,
  })
  async register(
    @Body({ schema: registerSchema }) body: z.infer<typeof registerSchema>,
    @Req() request: FastifyRequest,
  ) {
    await this.accounts.register(body.email, this.cookies.client(request));
    return accepted;
  }

  @Post('register/complete')
  @Header('cache-control', 'no-store')
  @Endpoint({
    summary: 'Set a name and password with the emailed token, and sign in',
    response: accessTokenSchema,
  })
  async completeRegistration(
    @Body({ schema: completeRegistrationSchema }) body: z.infer<typeof completeRegistrationSchema>,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return this.signedIn(reply, await this.accounts.completeRegistration(body, this.cookies.client(request)));
  }

  @Get('options')
  @Header('cache-control', 'public, max-age=300')
  @Endpoint({ summary: 'Which other ways to sign in are offered here', response: signInOptionsSchema })
  options() {
    return { oauth: this.oauth.offered() };
  }

  @Post('login')
  @Header('cache-control', 'no-store')
  @Endpoint({
    summary: 'Sign in with a password. With two-step sign-in on, continue at login/mfa',
    response: signInResultSchema,
  })
  async login(
    @Body({ schema: signInSchema }) body: z.infer<typeof signInSchema>,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const outcome = await this.signIn.withPassword(body.email, body.password, this.cookies.client(request));
    if ('session' in outcome) return this.signedIn(reply, outcome.session);
    this.cookies.setPending(reply, outcome.pending);
    return { status: 'mfa_required' as const };
  }

  @Post('login/mfa')
  @Header('cache-control', 'no-store')
  @Endpoint({
    summary: 'Finish signing in with an authenticator or recovery code',
    response: accessTokenSchema,
  })
  async loginSecondFactor(
    @Body({ schema: secondFactorSchema }) body: z.infer<typeof secondFactorSchema>,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const pending = this.cookies.read(request, 'mfa') ?? '';
    const client = this.cookies.client(request);
    return this.signedIn(
      reply,
      await this.signIn.withSecondFactor(pending, body.code, body.trustDevice, client),
    );
  }

  @Post('refresh')
  @Header('cache-control', 'no-store')
  @Endpoint({ summary: 'Get a new access token using the refresh cookie', response: accessTokenSchema })
  async refresh(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const token = this.cookies.read(request, 'refresh');
    if (!token) throw new AppError('unauthenticated');
    try {
      return this.signedIn(reply, await this.sessions.refresh(token, this.cookies.client(request)));
    } catch (error) {
      if (error instanceof AppError && error.code === 'unauthenticated') this.cookies.clear(reply, 'refresh');
      throw error;
    }
  }

  @Post('logout')
  @Endpoint({ summary: 'End this session', response: acceptedSchema })
  async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const token = this.cookies.read(request, 'refresh');
    if (token) await this.sessions.signOut(token);
    this.cookies.clear(reply, 'refresh');
    return accepted;
  }

  @Post('password/forgot')
  @Endpoint({
    summary: 'Email a link to choose a new password. The answer is the same for an unknown address',
    response: acceptedSchema,
    status: 202,
  })
  async forgotPassword(
    @Body({ schema: forgotPasswordSchema }) body: z.infer<typeof forgotPasswordSchema>,
    @Req() request: FastifyRequest,
  ) {
    await this.accounts.forgotPassword(body.email, this.cookies.client(request));
    return accepted;
  }

  @Post('password/reset')
  @Endpoint({
    summary: 'Choose a new password with the emailed token. Ends every session',
    response: acceptedSchema,
  })
  async resetPassword(@Body({ schema: resetPasswordSchema }) body: z.infer<typeof resetPasswordSchema>) {
    await this.accounts.resetPassword(body.token, body.password);
    return accepted;
  }

  // The next two are opened by the browser itself, not called by a program.
  @Get('oauth/:provider')
  @ApiExcludeEndpoint()
  beginOAuth(
    @Param({ schema: providerParams }) params: { provider: OAuthProviderName },
    @Res() reply: FastifyReply,
  ): void {
    const { url, flow } = this.oauth.begin(params.provider);
    this.cookies.setOAuthFlow(reply, flow);
    // The status is explicit because Nest has already set 200, which redirect() would keep.
    void reply.header('cache-control', 'no-store').redirect(url, 302);
  }

  @Get('oauth/:provider/callback')
  @ApiExcludeEndpoint()
  async finishOAuth(
    @Param({ schema: providerParams }) params: { provider: OAuthProviderName },
    @Query({ schema: callbackQuery }) query: z.infer<typeof callbackQuery>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const flow = this.cookies.read(request, 'oauth');
    const result = await this.oauth.finish(params.provider, query, flow, this.cookies.client(request));
    this.cookies.clear(reply, 'oauth');
    if ('session' in result) this.cookies.setSession(reply, result.session);
    if ('pending' in result) this.cookies.setPending(reply, result.pending);
    // No token in the address: the web app gets one from auth/refresh with the cookie just set.
    void reply
      .header('cache-control', 'no-store')
      .redirect(`${this.config.WEB_URL}/auth/callback?${describe(result)}`, 302);
  }

  private signedIn(reply: FastifyReply, session: IssuedSession) {
    this.cookies.setSession(reply, session);
    return { status: 'signed_in' as const, accessToken: session.accessToken, expiresIn: session.expiresIn };
  }
}

function describe(result: OAuthResult): string {
  if ('problem' in result) return `status=error&code=${result.problem}`;
  if ('linked' in result) return 'status=linked';
  return 'session' in result ? 'status=signed_in' : 'status=mfa_required';
}

@Public()
@Controller({ path: '.well-known', version: VERSION_NEUTRAL })
export class KeysController {
  constructor(private readonly tokens: AccessTokens) {}

  /** Lets the AI service and others check access tokens without being able to create them. */
  @Get('jwks.json')
  @ApiExcludeEndpoint()
  @Header('cache-control', 'public, max-age=300')
  keys() {
    return this.tokens.publicKeys();
  }
}
