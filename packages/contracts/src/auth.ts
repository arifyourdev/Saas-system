import { z } from 'zod';

import { optionalText, text } from './text.js';

export const emailSchema = z
  .string()
  .max(320)
  .trim()
  .toLowerCase()
  .meta({ format: 'email' }) // for the API description, which shows what comes before the pipe
  .pipe(z.email());

/** Length matters more than symbols. Known leaked passwords are refused separately, by the server. */
export const newPasswordSchema = z.string().min(12).max(128);

const displayName = text(100);
const linkToken = z.string().length(43);
/** Six digits from an authenticator app, or a recovery code. */
const secondFactor = optionalText(20).min(6);

export const registerSchema = z.strictObject({ email: emailSchema });
export const completeRegistrationSchema = z.strictObject({
  token: linkToken,
  displayName,
  password: newPasswordSchema,
});
export const signInSchema = z.strictObject({ email: emailSchema, password: z.string().min(1).max(128) });
export const secondFactorSchema = z.strictObject({
  code: secondFactor,
  /** Skip the second step on this browser for 30 days. */
  trustDevice: z.boolean().default(false),
});
export const forgotPasswordSchema = z.strictObject({ email: emailSchema });
export const resetPasswordSchema = z.strictObject({ token: linkToken, password: newPasswordSchema });
export const changePasswordSchema = z.strictObject({ password: newPasswordSchema });
export const reauthenticateSchema = z.union([
  z.strictObject({ password: z.string().min(1).max(128) }),
  z.strictObject({ code: secondFactor }),
]);
export const confirmTotpSchema = z.strictObject({ code: z.string().regex(/^\d{6}$/) });

export const acceptedSchema = z.object({ status: z.literal('accepted') }).meta({ id: 'Accepted' });

/** The refresh token is not here: it travels only in a cookie that scripts cannot read. */
export const accessTokenSchema = z
  .object({ status: z.literal('signed_in'), accessToken: z.string(), expiresIn: z.number().int() })
  .meta({ id: 'AccessToken' });
export const signInResultSchema = z
  .discriminatedUnion('status', [accessTokenSchema, z.object({ status: z.literal('mfa_required') })])
  .meta({ id: 'SignInResult' });

export const oauthProviders = ['google', 'github'] as const;
export const oauthProviderSchema = z.enum(oauthProviders);
export type OAuthProviderName = z.infer<typeof oauthProviderSchema>;
export const authorizationUrlSchema = z.object({ url: z.url() }).meta({ id: 'AuthorizationUrl' });

/** Which other ways to sign in this installation offers. */
export const signInOptionsSchema = z
  .object({ oauth: z.array(oauthProviderSchema) })
  .meta({ id: 'SignInOptions' });

export const changeNameSchema = z.strictObject({ displayName });
export const profileSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string(),
    hasPassword: z.boolean(),
    mfaEnabled: z.boolean(),
    recoveryCodesLeft: z.number().int(),
    identities: z.array(oauthProviderSchema),
  })
  .meta({ id: 'Profile' });

export const sessionListSchema = z
  .object({
    data: z.array(
      z.object({
        id: z.uuid(),
        current: z.boolean(),
        device: z.string(),
        ip: z.string().nullable(),
        createdAt: z.iso.datetime(),
        lastSeenAt: z.iso.datetime(),
      }),
    ),
  })
  .meta({ id: 'SessionList' });

export const totpSetupSchema = z.object({ secret: z.string(), uri: z.string() }).meta({ id: 'TotpSetup' });
export const recoveryCodesSchema = z
  .object({ recoveryCodes: z.array(z.string()) })
  .meta({ id: 'RecoveryCodes' });

export const loginHistorySchema = z
  .object({
    data: z.array(
      z.object({
        id: z.uuid(),
        occurredAt: z.iso.datetime(),
        outcome: z.string(),
        method: z.string(),
        ip: z.string().nullable(),
        device: z.string(),
      }),
    ),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'LoginHistory' });
