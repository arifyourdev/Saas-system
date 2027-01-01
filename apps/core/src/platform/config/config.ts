import { createPrivateKey, type KeyObject } from 'node:crypto';

import { z } from 'zod';

import type { SecretKey } from '../crypto/keyring.js';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const redisUrl = z.url({ protocol: /^rediss?$/ });
const port = z.coerce.number().int().min(0).max(65535);

/** `id:base64,id:base64`. The first key makes new values; the others still read old ones. */
const keyList = z.string().transform((list, context) => {
  const keys = list.split(',').map((entry) => {
    const [id = '', value = ''] = entry.split(':');
    return { id, secret: Buffer.from(value, 'base64') };
  });
  const valid = keys.every(({ id, secret }) => /^[\w-]{1,20}$/.test(id) && secret.length >= 32);
  if (!valid || new Set(keys.map((key) => key.id)).size !== keys.length) {
    context.addIssue({
      code: 'custom',
      message: 'expected id:base64 pairs with unique ids and 32 bytes or more',
    });
    return z.NEVER;
  }
  return keys as [SecretKey, ...SecretKey[]];
});

export interface SigningKey {
  id: string;
  privateKey: KeyObject;
}

const signingKeys = keyList.transform((keys, context) => {
  try {
    const parsed = keys.map(({ id, secret }) => ({
      id,
      privateKey: createPrivateKey({ key: secret, format: 'der', type: 'pkcs8' }),
    }));
    if (parsed.every(({ privateKey }) => privateKey.asymmetricKeyType === 'ed25519')) {
      return parsed as [SigningKey, ...SigningKey[]];
    }
  } catch {
    // Reported below. The original error could quote the key.
  }
  context.addIssue({ code: 'custom', message: 'expected Ed25519 private keys' });
  return z.NEVER;
});

const origin = z
  .url({ protocol: /^https?$/ })
  .refine((value) => URL.canParse(value) && new URL(value).origin === value, 'expected scheme and host only');

const storage = {
  STORAGE_REGION: z.string().min(1),
  /** Left out on AWS. Set for anything else that speaks the S3 protocol. */
  STORAGE_URL: origin.optional(),
  /** Where browsers reach the storage, if not at STORAGE_URL. */
  STORAGE_PUBLIC_URL: origin.optional(),
  /** Left out on AWS, where the server has a role of its own. */
  STORAGE_ACCESS_KEY_ID: z.string().optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
  /** Files wait here until they are scanned. */
  STORAGE_UPLOADS_BUCKET: z.string().min(3),
  STORAGE_FILES_BUCKET: z.string().min(3),
};
export type StorageConfig = z.infer<z.ZodObject<typeof storage>>;

const payments = {
  /** Without it the product works, but nothing can be bought. */
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_(test|live)_\w+$/)
    .optional(),
  /** Only for tests, which talk to an imitation. */
  STRIPE_API_URL: origin.optional(),
};

const assistant = {
  /** Where the AI service answers, inside our own network. Without it the product works, but has no assistant. */
  AI_URL: origin.optional(),
  /** Proves to each side that the other is ours. One, or two separated by a comma while replacing it. */
  AI_SERVICE_SECRETS: z
    .string()
    .regex(/^[\w+/=-]{32,200}(,[\w+/=-]{32,200})?$/)
    .transform((list) => list.split(','))
    .optional(),
};
export type AssistantConfig = z.infer<z.ZodObject<typeof assistant>>;

/** What every process needs. */
const base = {
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  DATABASE_URL_CORE: postgresUrl,
  /** Connections to PgBouncer held by one process. PgBouncer decides how many reach PostgreSQL. */
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  /** Cache, limits, presence and live updates: everything that may be lost. */
  REDIS_CACHE_URL: redisUrl,
};

/** Browser origins, separated by commas. */
const origins = z
  .string()
  .default('')
  .transform((list) => list.split(',').filter(Boolean))
  // A wildcard here would let any website call the API as a signed-in user.
  .pipe(z.array(origin));

const shared = {
  ...base,
  DATABASE_URL_IDENTITY: postgresUrl,
  /** Encrypts MFA secrets and signs links and cookies. */
  APP_SECRET_KEYS: keyList,
  /** Where people use the product. Emails and OAuth sign-in lead back here. */
  WEB_URL: origin,
  ...storage,
  ...payments,
  ...assistant,
};

interface PaymentConfig {
  NODE_ENV: string;
  STRIPE_SECRET_KEY?: string | undefined;
  STRIPE_WEBHOOK_SECRETS?: string[] | undefined;
  STRIPE_API_URL?: string | undefined;
}

function checkPayments(config: PaymentConfig, context: z.RefinementCtx): void {
  // It would receive the key that can move our customers' money.
  if (config.STRIPE_API_URL && config.NODE_ENV === 'production') {
    context.addIssue({ code: 'custom', path: ['STRIPE_API_URL'], message: 'not allowed in production' });
  }
}

/** Without webhooks people could pay and get nothing for it. */
function checkWebhooks(config: PaymentConfig, context: z.RefinementCtx): void {
  if (!config.STRIPE_SECRET_KEY !== !config.STRIPE_WEBHOOK_SECRETS) {
    context.addIssue({ code: 'custom', path: ['STRIPE_WEBHOOK_SECRETS'], message: 'set both or neither' });
  }
}

function checkAssistant(config: AssistantConfig, context: z.RefinementCtx): void {
  // The secret alone is fine: `pnpm setup:env` makes one before anyone decides to have an assistant.
  if (config.AI_URL && !config.AI_SERVICE_SECRETS) {
    context.addIssue({ code: 'custom', path: ['AI_SERVICE_SECRETS'], message: 'needed with AI_URL' });
  }
}

function checkStorage(config: StorageConfig, context: z.RefinementCtx): void {
  // A half-set pair would silently fall back to other credentials.
  if (!config.STORAGE_ACCESS_KEY_ID !== !config.STORAGE_SECRET_ACCESS_KEY) {
    context.addIssue({ code: 'custom', path: ['STORAGE_SECRET_ACCESS_KEY'], message: 'set both or neither' });
  }
  // One bucket for both would let people download files that nobody has scanned.
  if (config.STORAGE_UPLOADS_BUCKET === config.STORAGE_FILES_BUCKET) {
    context.addIssue({ code: 'custom', path: ['STORAGE_FILES_BUCKET'], message: 'must differ' });
  }
}

const apiSchema = z
  .object({
    ...shared,
    PORT: port.default(3000),
    /** Signs access tokens. Only the API holds these; other services verify with the public keys. */
    AUTH_SIGNING_KEYS: signingKeys,
    /** Public address of this API, used as the token issuer and for OAuth callbacks. */
    API_URL: origin,
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    /** For each IP address. Generous, because a whole office can share one. */
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(3000),
    /** For each signed-in person. The limit of an organization comes from its plan. */
    USER_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
    /** In progress in one process. Beyond this it answers "busy, try again shortly", from half of it to reports. */
    MAX_REQUESTS_AT_ONCE: z.coerce.number().int().positive().default(100),
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    CORS_ORIGINS: origins,
    /** One, or two separated by a comma while replacing it. */
    STRIPE_WEBHOOK_SECRETS: z
      .string()
      .regex(/^whsec_[\w+/=]+(,whsec_[\w+/=]+)*$/)
      .transform((list) => list.split(','))
      .optional(),
    /** Turn on after registering for tax at Stripe. */
    STRIPE_AUTOMATIC_TAX: z.stringbool().default(false),
  })
  .superRefine(checkStorage)
  .superRefine(checkAssistant)
  .superRefine(checkPayments)
  .superRefine(checkWebhooks);

const workerSchema = z
  .object({
    ...shared,
    WORKER_PORT: port.default(3001),
    DATABASE_URL_SYSTEM: postgresUrl,
    REDIS_QUEUE_URL: redisUrl,
    SMTP_URL: z.url({ protocol: /^smtps?$/ }),
    MAIL_FROM: z.string().min(3),
    /** ClamAV, such as tcp://clamav:3310. */
    SCANNER_URL: z.url({ protocol: /^tcp$/ }),
    /** How long a notification can be read in the product before it is sent by email. */
    NOTIFICATION_EMAIL_DELAY_SECONDS: z.coerce.number().int().min(0).max(3600).default(180),
  })
  .superRefine(checkStorage)
  .superRefine(checkAssistant)
  .superRefine(checkPayments);

/**
 * Keeps thousands of connections from browsers open, so it holds as little as possible: no signing key, no
 * encryption key, no identity database, no files and no queue.
 */
const realtimeSchema = z.object({
  ...base,
  REALTIME_PORT: port.default(3002),
  CORS_ORIGINS: origins,
  /** The issuer that access tokens must name. */
  API_URL: origin,
  /** Where the API publishes the public keys that verify access tokens. */
  AUTH_KEYS_URL: z.url({ protocol: /^https?$/ }),
});

export type ApiConfig = z.infer<typeof apiSchema>;
export type WorkerConfig = z.infer<typeof workerSchema>;
export type RealtimeConfig = z.infer<typeof realtimeSchema>;

export const loadApiConfig = (env: NodeJS.ProcessEnv): ApiConfig => parse(apiSchema, env);
export const loadWorkerConfig = (env: NodeJS.ProcessEnv): WorkerConfig => parse(workerSchema, env);
export const loadRealtimeConfig = (env: NodeJS.ProcessEnv): RealtimeConfig => parse(realtimeSchema, env);

/** Fails at startup, naming every bad variable but never its value: these include passwords. */
function parse<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv): z.infer<T> {
  // A line such as `PORT=` in an .env file means "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(present);
  if (result.success) return result.data;
  const names = result.error.issues.map((issue) => `${issue.path.join('.')} (${issue.code})`);
  throw new Error(`Invalid configuration: ${names.join(', ')}`);
}
