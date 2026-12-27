import { Module, type DynamicModule } from '@nestjs/common';

import { AttemptLimiter } from '../../platform/cache/attempt-limiter.js';
import { Cache } from '../../platform/cache/cache.js';
import { Keyring } from '../../platform/crypto/keyring.js';
import { IdentityDb } from '../../platform/database/identity-db.js';
import { Mailer } from '../../platform/email/mailer.js';
import { Authenticator } from '../../platform/http/access.js';
import { LOGGER, type Logger } from '../../platform/logging/logger.js';
import { Accounts } from './application/accounts.js';
import { Links } from './application/links.js';
import { LoginHistory } from './application/login-history.js';
import { OAuth } from './application/oauth.js';
import { SecondFactor } from './application/second-factor.js';
import { Sessions } from './application/sessions.js';
import { SignIn } from './application/sign-in.js';
import { AuthController, KeysController } from './http/auth.controller.js';
import { Cookies } from './http/cookies.js';
import { MeController } from './http/me.controller.js';
import { IDENTITY_CONFIG, type IdentityConfig, type IdentityWorkerConfig } from './identity.config.js';
import { AccessTokens } from './infrastructure/access-tokens.js';
import { configuredProviders, OAUTH_PROVIDERS } from './infrastructure/oauth-providers.js';
import { Passwords } from './infrastructure/passwords.js';
import { CleanUpIdentity } from './worker/clean-up.task.js';
import { EmailConsumer } from './worker/email.consumer.js';

const shared = (config: IdentityConfig | IdentityWorkerConfig) => [
  { provide: IDENTITY_CONFIG, useValue: config },
  { provide: Keyring, useValue: new Keyring(config.APP_SECRET_KEYS) },
  {
    provide: IdentityDb,
    inject: [LOGGER],
    useFactory: (logger: Logger) =>
      new IdentityDb({ url: config.DATABASE_URL_IDENTITY, size: config.DATABASE_POOL_SIZE, logger }),
  },
  Links,
];

/** The API side: signing in, sessions, and each person's own account. */
@Module({})
export class IdentityModule {
  static register(config: IdentityConfig): DynamicModule {
    return {
      module: IdentityModule,
      controllers: [AuthController, KeysController, MeController],
      providers: [
        ...shared(config),
        { provide: OAUTH_PROVIDERS, useValue: configuredProviders(config) },
        { provide: AttemptLimiter, inject: [Cache], useFactory: (cache: Cache) => new AttemptLimiter(cache) },
        { provide: Authenticator, useExisting: Sessions },
        AccessTokens,
        Accounts,
        Cookies,
        LoginHistory,
        OAuth,
        Passwords,
        SecondFactor,
        Sessions,
        SignIn,
      ],
      exports: [Authenticator],
    };
  }
}

/** The worker side: emails and clean-up. */
@Module({})
export class IdentityWorkerModule {
  static register(config: IdentityWorkerConfig): DynamicModule {
    return {
      module: IdentityWorkerModule,
      providers: [
        ...shared(config),
        { provide: Mailer, useValue: new Mailer({ url: config.SMTP_URL, from: config.MAIL_FROM }) },
        EmailConsumer,
        CleanUpIdentity,
      ],
      exports: [EmailConsumer, CleanUpIdentity],
    };
  }
}
