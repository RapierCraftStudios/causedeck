// Integration provider switches (spike §9). Every switch defaults to a provider that needs no
// secret (a mock, console or, for citations, the in-process corpus) so dev and CI boot without
// secrets; real credentials are required only on the selected branch.
import { z } from 'zod';

import type { KeyMetaRecord } from './registry.ts';
import { secret } from './secret.ts';

/** AWS regions in India: Mumbai and Hyderabad. */
export const INDIA_AWS_REGIONS = ['ap-south-1', 'ap-south-2'] as const;

const required = z.string().min(1);

export const providerKeys = {
  EMAIL_PROVIDER: {
    domain: 'email',
    type: 'enum(console|ses|smtp)',
    description: 'Email transport. `console` logs messages; `ses` and `smtp` send them.',
    default: 'console',
    requiredWhen: 'never (defaults to console)',
    ownerIssue: 23,
  },
  SES_REGION: {
    domain: 'email',
    type: 'string',
    description: 'Amazon SES region (ap-south-1 for India).',
    requiredWhen: 'EMAIL_PROVIDER=ses',
    ownerIssue: 23,
    credentialIssue: 110,
  },
  SES_ACCESS_KEY_ID: {
    domain: 'email',
    type: 'string',
    description: 'Amazon SES IAM access key id.',
    requiredWhen: 'EMAIL_PROVIDER=ses',
    ownerIssue: 23,
    credentialIssue: 110,
  },
  SES_SECRET_ACCESS_KEY: {
    domain: 'email',
    type: 'secret',
    description: 'Amazon SES IAM secret access key.',
    requiredWhen: 'EMAIL_PROVIDER=ses',
    ownerIssue: 23,
    credentialIssue: 110,
    secret: true,
  },
  SMTP_URL: {
    domain: 'email',
    type: 'secret url',
    description: 'SMTP connection URL. Local default points at Mailpit (#5).',
    devDefault: 'smtp://localhost:1025',
    requiredWhen: 'EMAIL_PROVIDER=smtp',
    ownerIssue: 23,
    credentialIssue: 110,
    secret: true,
  },
  SMS_PROVIDER: {
    domain: 'sms',
    type: 'enum(console|msg91)',
    description:
      'SMS transport for phone sign-in OTPs. `console` logs messages outside production; `msg91` sends through a DLT-registered template.',
    default: 'console',
    requiredWhen: 'never (defaults to console)',
    ownerIssue: 503,
  },
  SMS_AUTH_KEY: {
    domain: 'sms',
    type: 'secret',
    description: 'MSG91 auth key.',
    requiredWhen: 'SMS_PROVIDER=msg91',
    ownerIssue: 503,
    secret: true,
  },
  SMS_SENDER_ID: {
    domain: 'sms',
    type: 'string',
    description: 'DLT-registered six-character sender id (header).',
    requiredWhen: 'SMS_PROVIDER=msg91',
    ownerIssue: 503,
  },
  SMS_DLT_ENTITY_ID: {
    domain: 'sms',
    type: 'string',
    description: 'DLT principal entity id registered with the operator.',
    requiredWhen: 'SMS_PROVIDER=msg91',
    ownerIssue: 503,
  },
  SMS_OTP_TEMPLATE_ID: {
    domain: 'sms',
    type: 'string',
    description: 'MSG91 template id of the DLT-registered OTP template.',
    requiredWhen: 'SMS_PROVIDER=msg91',
    ownerIssue: 503,
  },
  AI_PROVIDER: {
    domain: 'ai',
    type: 'enum(mock|bedrock|sarvam|chatgpt-plan)',
    description:
      'AI gateway provider. `mock` returns canned responses. `chatgpt-plan` is preview only (Sign in with ChatGPT plan usage, demo workspaces only, never real client data; production also needs ALLOW_PREVIEW_PLAN_PROVIDER=true).',
    default: 'mock',
    requiredWhen: 'never (defaults to mock)',
    ownerIssue: 44,
  },
  BEDROCK_REGION: {
    domain: 'ai',
    type: 'string',
    description: 'AWS Bedrock region. Must be an India region while AI_INDIA_ONLY=true.',
    default: 'ap-south-1',
    requiredWhen: 'AI_PROVIDER=bedrock',
    ownerIssue: 44,
    credentialIssue: 112,
  },
  BEDROCK_ACCESS_KEY_ID: {
    domain: 'ai',
    type: 'string',
    description: 'AWS Bedrock IAM access key id.',
    requiredWhen: 'AI_PROVIDER=bedrock',
    ownerIssue: 44,
    credentialIssue: 112,
  },
  BEDROCK_SECRET_ACCESS_KEY: {
    domain: 'ai',
    type: 'secret',
    description: 'AWS Bedrock IAM secret access key.',
    requiredWhen: 'AI_PROVIDER=bedrock',
    ownerIssue: 44,
    credentialIssue: 112,
    secret: true,
  },
  BEDROCK_MODEL_ID: {
    domain: 'ai',
    type: 'string',
    description: 'AWS Bedrock model id.',
    requiredWhen: 'AI_PROVIDER=bedrock',
    ownerIssue: 44,
    credentialIssue: 112,
  },
  BEDROCK_DRAFTING_MODEL_ID: {
    domain: 'ai',
    type: 'string',
    description:
      'AWS Bedrock Sonnet-class model id for drafting tasks. Defaults to BEDROCK_MODEL_ID.',
    requiredWhen: 'never (optional with AI_PROVIDER=bedrock)',
    ownerIssue: 44,
    credentialIssue: 112,
  },
  AI_MAX_CONCURRENCY_PER_WORKSPACE: {
    domain: 'ai',
    type: 'integer (1-32)',
    description: 'Maximum concurrent AI gateway calls per workspace.',
    default: '4',
    requiredWhen: 'never (defaults to 4)',
    ownerIssue: 44,
  },
  SARVAM_NO_TRAINING_CONFIRMED: {
    domain: 'ai',
    type: 'literal(true)',
    description:
      'Set to true once the Sarvam contract confirms no training on customer data. Production refuses to boot with a real Sarvam key without it.',
    requiredWhen: 'NODE_ENV=production and AI_PROVIDER=sarvam',
    ownerIssue: 44,
    credentialIssue: 113,
  },
  SARVAM_API_KEY: {
    domain: 'ai',
    type: 'secret',
    description: 'Sarvam API key (Indic STT and OCR).',
    requiredWhen: 'AI_PROVIDER=sarvam',
    ownerIssue: 44,
    credentialIssue: 113,
    secret: true,
  },
  CHATGPT_PLAN_TOKEN_FILE: {
    domain: 'ai',
    type: 'string',
    description:
      'Path of the owner-only (0600) token file written by `pnpm --filter @causedeck/ai chatgpt-plan:login` (preview only).',
    requiredWhen: 'AI_PROVIDER=chatgpt-plan',
    ownerIssue: 1165,
  },
  CHATGPT_PLAN_MODEL: {
    domain: 'ai',
    type: 'string',
    description: 'Model the preview-only chatgpt-plan provider asks the Responses API for.',
    requiredWhen: 'AI_PROVIDER=chatgpt-plan',
    ownerIssue: 1165,
  },
  CHATGPT_PLAN_CLIENT_ID: {
    domain: 'ai',
    type: 'string',
    description:
      'The issued `oaiapp_…` client id of the preview chatgpt-plan login. Overrides the id saved in the token file.',
    requiredWhen: 'never (optional with AI_PROVIDER=chatgpt-plan)',
    ownerIssue: 1165,
  },
  CITATION_RESOLVER: {
    domain: 'ai',
    type: 'enum(corpus|mock|indian-kanoon)',
    description:
      'Citation checker resolver (#77, #1136). `corpus` resolves against the stored judgment and statute corpus in-process; `mock` is deterministic and offline (CI); `indian-kanoon` calls the Indian Kanoon API.',
    default: 'corpus',
    requiredWhen: 'never (defaults to corpus)',
    ownerIssue: 77,
  },
  INDIAN_KANOON_API_TOKEN: {
    domain: 'ai',
    type: 'secret',
    description: 'Indian Kanoon API token for the citation checker.',
    requiredWhen: 'CITATION_RESOLVER=indian-kanoon',
    ownerIssue: 77,
    credentialIssue: 114,
    secret: true,
  },
  STORAGE_PROVIDER: {
    domain: 'storage',
    type: 'enum(minio|s3)',
    description: 'Object storage backend: MinIO on the VPS or AWS S3 ap-south-1.',
    default: 'minio',
    requiredWhen: 'never (defaults to minio)',
    ownerIssue: 21,
  },
  S3_ENDPOINT: {
    domain: 'storage',
    type: 'url',
    description: 'S3-compatible endpoint. Local default points at MinIO (#5).',
    devDefault: 'http://localhost:9000',
    requiredWhen: 'STORAGE_PROVIDER=minio',
    ownerIssue: 21,
  },
  S3_REGION: {
    domain: 'storage',
    type: 'string',
    description:
      'Storage region. Must be an India region (ap-south-1, ap-south-2) unless AWS_REGION_OVERRIDE_ACK is set.',
    default: 'ap-south-1',
    requiredWhen: 'never (defaults to ap-south-1)',
    ownerIssue: 21,
  },
  S3_BUCKET: {
    domain: 'storage',
    type: 'string',
    description: 'Bucket for tenant documents.',
    devDefault: 'causedeck-dev',
    requiredWhen: 'always (dev default outside production)',
    ownerIssue: 21,
  },
  S3_ACCESS_KEY: {
    domain: 'storage',
    type: 'secret',
    description: 'S3 access key.',
    devDefault: 'minioadmin',
    requiredWhen: 'always (dev default outside production)',
    ownerIssue: 21,
    credentialIssue: 116,
    secret: true,
  },
  S3_SECRET_KEY: {
    domain: 'storage',
    type: 'secret',
    description: 'S3 secret key.',
    devDefault: 'minioadmin',
    requiredWhen: 'always (dev default outside production)',
    ownerIssue: 21,
    credentialIssue: 116,
    secret: true,
  },
  CORPUS_STORAGE_PROVIDER: {
    domain: 'storage',
    type: 'enum(same|s3)',
    description:
      'Object store for public corpus data only (PDF cache, corpus snapshots; #1275). `same` uses the main store; `s3` uses a separate S3-compatible store (Cloudflare R2, Backblaze B2) that is never given client data.',
    default: 'same',
    requiredWhen: 'never (defaults to same)',
    ownerIssue: 1275,
  },
  CORPUS_S3_ENDPOINT: {
    domain: 'storage',
    type: 'url',
    description: 'S3-compatible endpoint of the corpus store (R2 or B2). Omit for AWS S3.',
    requiredWhen: 'CORPUS_STORAGE_PROVIDER=s3 (for R2 or B2)',
    ownerIssue: 1275,
  },
  CORPUS_S3_BUCKET: {
    domain: 'storage',
    type: 'string',
    description: 'Bucket for public corpus data.',
    requiredWhen: 'CORPUS_STORAGE_PROVIDER=s3',
    ownerIssue: 1275,
  },
  CORPUS_S3_REGION: {
    domain: 'storage',
    type: 'string',
    description: 'Corpus store region (`auto` for R2). Public data, so no India-region rule.',
    default: 'auto',
    requiredWhen: 'never (defaults to auto)',
    ownerIssue: 1275,
  },
  CORPUS_S3_ACCESS_KEY: {
    domain: 'storage',
    type: 'secret',
    description: 'Corpus store access key.',
    requiredWhen: 'CORPUS_STORAGE_PROVIDER=s3',
    ownerIssue: 1275,
    credentialIssue: 107,
    secret: true,
  },
  CORPUS_S3_SECRET_KEY: {
    domain: 'storage',
    type: 'secret',
    description: 'Corpus store secret key.',
    requiredWhen: 'CORPUS_STORAGE_PROVIDER=s3',
    ownerIssue: 1275,
    credentialIssue: 107,
    secret: true,
  },
  BILLING_PROVIDER: {
    domain: 'billing',
    type: 'enum(mock|razorpay)',
    description: 'Billing provider. `mock` simulates subscriptions.',
    default: 'mock',
    requiredWhen: 'never (defaults to mock)',
    ownerIssue: 28,
  },
  RAZORPAY_KEY_ID: {
    domain: 'billing',
    type: 'string',
    description: 'Razorpay API key id.',
    requiredWhen: 'BILLING_PROVIDER=razorpay',
    ownerIssue: 28,
    credentialIssue: 111,
  },
  RAZORPAY_SECRET: {
    domain: 'billing',
    type: 'secret',
    description: 'Razorpay API key secret.',
    requiredWhen: 'BILLING_PROVIDER=razorpay',
    ownerIssue: 28,
    credentialIssue: 111,
    secret: true,
  },
  RAZORPAY_WEBHOOK_SECRET: {
    domain: 'billing',
    type: 'secret',
    description: 'Razorpay webhook signing secret.',
    requiredWhen: 'BILLING_PROVIDER=razorpay',
    ownerIssue: 28,
    credentialIssue: 111,
    secret: true,
  },
  AUTH_GOOGLE_ENABLED: {
    domain: 'auth',
    type: 'boolean',
    description: 'Enable Google OAuth sign-in.',
    default: 'false',
    requiredWhen: 'never (defaults to false)',
    ownerIssue: 12,
  },
  GOOGLE_CLIENT_ID: {
    domain: 'auth',
    type: 'string',
    description: 'Google OAuth client id.',
    requiredWhen: 'AUTH_GOOGLE_ENABLED=true',
    ownerIssue: 12,
    credentialIssue: 109,
  },
  GOOGLE_CLIENT_SECRET: {
    domain: 'auth',
    type: 'secret',
    description: 'Google OAuth client secret.',
    requiredWhen: 'AUTH_GOOGLE_ENABLED=true',
    ownerIssue: 12,
    credentialIssue: 109,
    secret: true,
  },
  SENTRY_ENABLED: {
    domain: 'observability',
    type: 'boolean',
    description: 'Report errors to Sentry.',
    default: 'false',
    requiredWhen: 'never (defaults to false)',
    ownerIssue: 13,
  },
  SENTRY_DSN: {
    domain: 'observability',
    type: 'url',
    description: 'Sentry DSN.',
    requiredWhen: 'SENTRY_ENABLED=true',
    ownerIssue: 13,
    credentialIssue: 115,
  },
} satisfies KeyMetaRecord;

const d = (name: keyof typeof providerKeys) => providerKeys[name].description;
const on = z.literal('true').transform(() => true as const);
const off = z.literal('false').transform(() => false as const);

export const emailProvider = z.discriminatedUnion('EMAIL_PROVIDER', [
  z.object({ EMAIL_PROVIDER: z.literal('console').describe(d('EMAIL_PROVIDER')) }),
  z.object({
    EMAIL_PROVIDER: z.literal('ses'),
    SES_REGION: required.describe(d('SES_REGION')),
    SES_ACCESS_KEY_ID: required.describe(d('SES_ACCESS_KEY_ID')),
    SES_SECRET_ACCESS_KEY: secret(required).describe(d('SES_SECRET_ACCESS_KEY')),
  }),
  z.object({
    EMAIL_PROVIDER: z.literal('smtp'),
    SMTP_URL: secret(z.url({ protocol: /^smtps?$/ })).describe(d('SMTP_URL')),
  }),
]);

export const smsProvider = z.discriminatedUnion('SMS_PROVIDER', [
  z.object({ SMS_PROVIDER: z.literal('console').describe(d('SMS_PROVIDER')) }),
  z.object({
    SMS_PROVIDER: z.literal('msg91'),
    SMS_AUTH_KEY: secret(required).describe(d('SMS_AUTH_KEY')),
    SMS_SENDER_ID: required.describe(d('SMS_SENDER_ID')),
    SMS_DLT_ENTITY_ID: required.describe(d('SMS_DLT_ENTITY_ID')),
    SMS_OTP_TEMPLATE_ID: required.describe(d('SMS_OTP_TEMPLATE_ID')),
  }),
]);

const aiCommon = {
  AI_MAX_CONCURRENCY_PER_WORKSPACE: z.coerce
    .number()
    .int()
    .min(1)
    .max(32)
    .describe(d('AI_MAX_CONCURRENCY_PER_WORKSPACE')),
};

export const aiProvider = z.discriminatedUnion('AI_PROVIDER', [
  z.object({ AI_PROVIDER: z.literal('mock').describe(d('AI_PROVIDER')), ...aiCommon }),
  z.object({
    ...aiCommon,
    AI_PROVIDER: z.literal('bedrock'),
    BEDROCK_REGION: required.describe(d('BEDROCK_REGION')),
    BEDROCK_ACCESS_KEY_ID: required.describe(d('BEDROCK_ACCESS_KEY_ID')),
    BEDROCK_SECRET_ACCESS_KEY: secret(required).describe(d('BEDROCK_SECRET_ACCESS_KEY')),
    BEDROCK_MODEL_ID: required.describe(d('BEDROCK_MODEL_ID')),
    BEDROCK_DRAFTING_MODEL_ID: z
      .string()
      .min(1)
      .optional()
      .describe(d('BEDROCK_DRAFTING_MODEL_ID')),
  }),
  z.object({
    ...aiCommon,
    AI_PROVIDER: z.literal('sarvam'),
    SARVAM_API_KEY: secret(required).describe(d('SARVAM_API_KEY')),
    SARVAM_NO_TRAINING_CONFIRMED: on.optional().describe(d('SARVAM_NO_TRAINING_CONFIRMED')),
  }),
  z.object({
    ...aiCommon,
    AI_PROVIDER: z.literal('chatgpt-plan'),
    CHATGPT_PLAN_TOKEN_FILE: required.describe(d('CHATGPT_PLAN_TOKEN_FILE')),
    CHATGPT_PLAN_MODEL: required.describe(d('CHATGPT_PLAN_MODEL')),
    CHATGPT_PLAN_CLIENT_ID: z
      .string()
      .regex(/^oaiapp_/, 'must be the issued oaiapp_… client id')
      .optional()
      .describe(d('CHATGPT_PLAN_CLIENT_ID')),
  }),
]);

export const citationResolver = z.discriminatedUnion('CITATION_RESOLVER', [
  // `corpus` and `mock` share one shape, so they share one variant: every variant multiplies the
  // `ProviderEnv` intersection, and a fourth AI provider (#1165) pushed it past TS2590.
  z.object({ CITATION_RESOLVER: z.enum(['corpus', 'mock']).describe(d('CITATION_RESOLVER')) }),
  z.object({
    CITATION_RESOLVER: z.literal('indian-kanoon'),
    INDIAN_KANOON_API_TOKEN: secret(required).describe(d('INDIAN_KANOON_API_TOKEN')),
  }),
]);

const s3Credentials = {
  S3_REGION: required.describe(d('S3_REGION')),
  S3_BUCKET: required.describe(d('S3_BUCKET')),
  S3_ACCESS_KEY: secret(required).describe(d('S3_ACCESS_KEY')),
  S3_SECRET_KEY: secret(required).describe(d('S3_SECRET_KEY')),
};

export const storageProvider = z.discriminatedUnion('STORAGE_PROVIDER', [
  z.object({
    STORAGE_PROVIDER: z.literal('minio').describe(d('STORAGE_PROVIDER')),
    S3_ENDPOINT: z.url().describe(d('S3_ENDPOINT')),
    ...s3Credentials,
  }),
  z.object({
    STORAGE_PROVIDER: z.literal('s3'),
    S3_ENDPOINT: z.url().optional().describe(d('S3_ENDPOINT')),
    ...s3Credentials,
  }),
]);

// A flat object plus a refinement, not a discriminated union: another union variant multiplies the
// `ProviderEnv` intersection and tips it past TS2590 (see `citationResolver`).
export const corpusStorageProvider = z
  .object({
    CORPUS_STORAGE_PROVIDER: z.enum(['same', 's3']).describe(d('CORPUS_STORAGE_PROVIDER')),
    CORPUS_S3_ENDPOINT: z.url().optional().describe(d('CORPUS_S3_ENDPOINT')),
    CORPUS_S3_REGION: required.optional().describe(d('CORPUS_S3_REGION')),
    CORPUS_S3_BUCKET: required.optional().describe(d('CORPUS_S3_BUCKET')),
    CORPUS_S3_ACCESS_KEY: secret(required).optional().describe(d('CORPUS_S3_ACCESS_KEY')),
    CORPUS_S3_SECRET_KEY: secret(required).optional().describe(d('CORPUS_S3_SECRET_KEY')),
  })
  .superRefine((env, ctx) => {
    if (env.CORPUS_STORAGE_PROVIDER !== 's3') return;
    for (const key of [
      'CORPUS_S3_BUCKET',
      'CORPUS_S3_ACCESS_KEY',
      'CORPUS_S3_SECRET_KEY',
    ] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'is required' });
      }
    }
  });

export const billingProvider = z.discriminatedUnion('BILLING_PROVIDER', [
  z.object({ BILLING_PROVIDER: z.literal('mock').describe(d('BILLING_PROVIDER')) }),
  z.object({
    BILLING_PROVIDER: z.literal('razorpay'),
    RAZORPAY_KEY_ID: required.describe(d('RAZORPAY_KEY_ID')),
    RAZORPAY_SECRET: secret(required).describe(d('RAZORPAY_SECRET')),
    RAZORPAY_WEBHOOK_SECRET: secret(required).describe(d('RAZORPAY_WEBHOOK_SECRET')),
  }),
]);

export const googleAuth = z.discriminatedUnion('AUTH_GOOGLE_ENABLED', [
  z.object({ AUTH_GOOGLE_ENABLED: off.describe(d('AUTH_GOOGLE_ENABLED')) }),
  z.object({
    AUTH_GOOGLE_ENABLED: on,
    GOOGLE_CLIENT_ID: required.describe(d('GOOGLE_CLIENT_ID')),
    GOOGLE_CLIENT_SECRET: secret(required).describe(d('GOOGLE_CLIENT_SECRET')),
  }),
]);

export const sentry = z.discriminatedUnion('SENTRY_ENABLED', [
  z.object({ SENTRY_ENABLED: off.describe(d('SENTRY_ENABLED')) }),
  z.object({ SENTRY_ENABLED: on, SENTRY_DSN: z.url().describe(d('SENTRY_DSN')) }),
]);

export const providerSchemas = [
  emailProvider,
  smsProvider,
  aiProvider,
  citationResolver,
  storageProvider,
  corpusStorageProvider,
  billingProvider,
  googleAuth,
  sentry,
] as const;

/** Boolean switches used as union discriminators; normalised to `'true'`/`'false'` first. */
export const BOOLEAN_SWITCHES = ['AUTH_GOOGLE_ENABLED', 'SENTRY_ENABLED'] as const;

/** Provider values that only simulate an integration; rejected in production by default. */
export const MOCK_PROVIDERS = {
  EMAIL_PROVIDER: 'console',
  AI_PROVIDER: 'mock',
  BILLING_PROVIDER: 'mock',
} as const;

export type ProviderEnv = z.output<typeof emailProvider> &
  z.output<typeof smsProvider> &
  z.output<typeof aiProvider> &
  z.output<typeof citationResolver> &
  z.output<typeof storageProvider> &
  z.output<typeof corpusStorageProvider> &
  z.output<typeof billingProvider> &
  z.output<typeof googleAuth> &
  z.output<typeof sentry>;
