# Environment variables

Every app and package reads configuration through `@causedeck/config/env` (spike §3.2). Nothing
else reads `process.env`; ESLint's `no-process-env` rule enforces this outside
`packages/config/src/env` and `packages/config/scripts`.

```ts
import { serverEnv } from '@causedeck/config/env'; // server code only
import { clientEnv } from '@causedeck/config/env/client'; // browser-safe, NEXT_PUBLIC_* only

const env = serverEnv(); // validated once, then cached
if (env.EMAIL_PROVIDER === 'ses') sendWith(env.SES_SECRET_ACCESS_KEY.reveal());
```

## No credentials in dev and CI

Each integration has a provider switch that defaults to a mock or console provider (spike §9).
Credentials are validated only when the provider that needs them is selected, so the schema
boots with an empty environment plus `NODE_ENV`. CI uses the committed `.env.ci`, which holds no
secrets. Real credentials come from the `chore(human)` issues in the last column below (#109 for
Google OAuth, #110 SES, #111 Razorpay, #112 Bedrock, #113 Sarvam, #115 Sentry, #116 deploy secrets).

| Switch | Default | Real providers |
|---|---|---|
| `EMAIL_PROVIDER` | `console` | `ses`, `smtp` |
| `SMS_PROVIDER` | `console` | `msg91` |
| `AI_PROVIDER` | `mock` | `bedrock`, `sarvam`, `chatgpt-plan` (preview only) |
| `CITATION_RESOLVER` | `corpus` | `mock`, `indian-kanoon` |
| `STORAGE_PROVIDER` | `minio` | `minio`, `s3` |
| `BILLING_PROVIDER` | `mock` | `razorpay` |
| `AUTH_GOOGLE_ENABLED` | `false` | `true` |
| `SENTRY_ENABLED` | `false` | `true` |

## Rules

- **Dev defaults** (local Postgres, MinIO and Mailpit URLs from #5, plus dev-only placeholder
  secrets) apply only when `NODE_ENV` is not `production`.
- **Production** requires `DATABASE_URL`, `APP_URL`, `API_URL`, `BETTER_AUTH_SECRET` (at least 32
  characters, not the dev placeholder) and `KEK_BASE64` (exactly 32 bytes, not the dev placeholder).
  It rejects the mock providers (`console` email, `mock` AI, `mock` billing) unless
  `ALLOW_MOCK_PROVIDERS=true`.
- **India-only AI**: `AI_INDIA_ONLY` defaults to `true`. Turning it off in production needs
  `AI_INDIA_ONLY_OVERRIDE_ACK=I_UNDERSTAND`. While it is on, `BEDROCK_REGION` must be an India region. Production refuses to boot with a real
  `SARVAM_API_KEY` unless `SARVAM_NO_TRAINING_CONFIRMED=true` (the contract's no-training term).
- **Preview ChatGPT plan provider (#1165)**: `AI_PROVIDER=chatgpt-plan` uses the founder's ChatGPT
  plan through OpenAI's official Sign in with ChatGPT plan usage, for the self-hosted review preview
  only. Production refuses it unless `ALLOW_PREVIEW_PLAN_PROVIDER=true`. Even then it answers only in
  demo workspaces (`is_demo` and an `isDemoWorkspaceSlug` slug); any real workspace raises
  `ResidencyViolationError`, so real client data never reaches it. It is not for production with
  real client data: production stays on Bedrock India (#112), and a paid or remotely hosted
  multi-user deployment needs OpenAI's interest-form approval first. Sign in once with
  `pnpm --filter @causedeck/ai chatgpt-plan:login --token-file <path>`, then set
  `CHATGPT_PLAN_TOKEN_FILE` to that path and `CHATGPT_PLAN_MODEL`.
- **Preview self-hosted embeddings (#1198)**: `EMBED_PROVIDER=bge-m3` with `BGE_M3_URL` (and
  `BGE_M3_TOKEN` when the server needs one) makes the corpus embed job, research search and the
  copilot use a self-hosted bge-m3 server; otherwise they use the mock embedder. The self-hosted
  server is preview-only: it reports region `self-hosted` and passes India-only mode only with
  `ALLOW_PREVIEW_SELF_HOSTED_EMBED=true`. Under `NODE_ENV=production` that flag is refused unless
  `ADMIN_ENV_LABEL=staging` or `development` (an unset label counts as production). Production
  residency is unchanged: only the AWS India regions pass. The embed job sends
  `EMBED_BATCH_SIZE` segments per request (default 32) and re-embeds vectors from another model
  version.
- **Data residency**: `AWS_REGION` defaults to `ap-south-1` and `DATA_REGION` to `in`. A non-India
  value (anything except `ap-south-1`/`ap-south-2`, or a `DATA_REGION` other than `in`) is rejected
  unless `AWS_REGION_OVERRIDE_ACK=I_UNDERSTAND`.
- **Errors**: invalid configuration throws one `EnvValidationError` listing every invalid key.
  Messages never include the supplied values.
- **Secrets** are wrapped in `Secret`: `JSON.stringify`, `String()`, `util.inspect` and pino all
  print `[REDACTED]`. Call `reveal()` where the value is used.
- **Client env** holds only `NEXT_PUBLIC_*` keys. Importing `@causedeck/config/env` from a client
  module (`*.client.ts(x)`, `components/**`, `packages/ui/**`) fails lint, and calling it in a
  browser throws.
- **`SKIP_ENV_VALIDATION=1`** skips validation for Docker image builds only. Any other value is
  rejected. With validation skipped, values are raw strings (no `Secret` wrapping).
- **Kill switches**: every `KILL_<NAME>` key is parsed as a boolean into `env.killSwitches` (#22).

## Adding a key

1. Add the key and its metadata to `packages/config/src/env/schema.ts`, `providers.ts` or
   `client.ts`.
2. Run `pnpm env:example` and commit `.env.example`. `pnpm env:example:check` and the config unit
   tests fail if it is stale.
3. Add a row to the table below. A unit test checks that every schema key has a row.

## Keys

| Key | Type | Default | Required when | Owner issue | Real-credential issue |
|---|---|---|---|---|---|
| `NODE_ENV` | enum(development\|test\|production) | `development` | never (defaults to development) | #4 | — |
| `CI` | boolean | `false` | never | #3 | — |
| `LOG_LEVEL` | enum(fatal\|error\|warn\|info\|debug\|trace\|silent) | `info` | never (defaults to info) | #13 | — |
| `AWS_REGION` | string | `ap-south-1` | never (defaults to ap-south-1) | #4 | — |
| `DATA_REGION` | string | `in` | never (defaults to in) | #4 | — |
| `AWS_REGION_OVERRIDE_ACK` | literal(I_UNDERSTAND) | — | AWS_REGION or DATA_REGION outside India | #4 | — |
| `AI_INDIA_ONLY` | boolean | `true` | never (defaults to true) | #44 | — |
| `AI_INDIA_ONLY_OVERRIDE_ACK` | literal(I_UNDERSTAND) | — | NODE_ENV=production and AI_INDIA_ONLY=false | #44 | — |
| `ALLOW_MOCK_PROVIDERS` | boolean | `false` | never | #4 | — |
| `ALLOW_PREVIEW_PLAN_PROVIDER` | boolean | `false` | NODE_ENV=production and AI_PROVIDER=chatgpt-plan | #1165 | — |
| `SKIP_ENV_VALIDATION` | literal(1) | — | never | #4 | — |
| `DATABASE_URL` | secret url | dev placeholder (non-prod only) | NODE_ENV=production | #6 | #116 |
| `DATABASE_URL_OWNER` | secret url | dev placeholder (non-prod only) | running migrations | #6 | #116 |
| `DB_POOL_MAX` | integer (1-200) | `10` | never (defaults to 10) | #805 | — |
| `DB_AUTH_POOL_MAX` | integer (0-50) | `3` | never (defaults to 3) | #805 | — |
| `DB_CONNECT_TIMEOUT_SECONDS` | integer (1-120) | `5` | never (defaults to 5) | #805 | — |
| `APP_URL` | url | `http://localhost:3000` (non-prod only) | NODE_ENV=production | #10 | — |
| `API_URL` | url | `http://localhost:3001` (non-prod only) | NODE_ENV=production | #14 | — |
| `BETTER_AUTH_SECRET` | secret (>= 32 chars) | dev placeholder (non-prod only) | NODE_ENV=production | #12 | #116 |
| `STATUS_SIGNING_KEY` | secret (>= 32 chars) | dev placeholder (non-prod only) | NODE_ENV=production | #769 | — |
| `KEK_BASE64` | secret base64 (32 bytes) | dev placeholder (non-prod only) | NODE_ENV=production | #21 | #116 |
| `VAPID_PUBLIC_KEY` | string | — | VAPID_PRIVATE_KEY is set | #23 | #116 |
| `VAPID_PRIVATE_KEY` | secret | — | VAPID_PUBLIC_KEY is set | #23 | #116 |
| `VAPID_SUBJECT` | mailto: or https url | — | never | #197 | — |
| `WHATSAPP_PHONE_NUMBER_ID` | string | — | WHATSAPP_ACCESS_TOKEN is set | #679 | #488 |
| `WHATSAPP_ACCESS_TOKEN` | secret | — | WHATSAPP_PHONE_NUMBER_ID is set | #679 | #488 |
| `WHATSAPP_API_VERSION` | string (vNN.N) | — | never | #679 | — |
| `WHATSAPP_OTP_TEMPLATE_NAME` | string | — | never | #711 | #488 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | url | — | never | #13 | — |
| `API_PORT` | port | `3001` | never (defaults to 3001) | #14 | — |
| `WORKER_PORT` | port | `3003` | never (defaults to 3003) | #15 | — |
| `GIT_SHA` | string | — | never | #13 | — |
| `ADMIN_URL` | url | `http://localhost:3200` (non-prod only) | NODE_ENV=production, for apps/admin only | #309 | — |
| `ADMIN_IP_ALLOWLIST` | list (comma-separated IPs/CIDRs) | — | never (set per deployment) | #309 | — |
| `CF_ACCESS_AUD` | string | — | never (set per deployment) | #309 | — |
| `CF_ACCESS_TEAM_DOMAIN` | host | — | CF_ACCESS_AUD is set | #309 | — |
| `ADMIN_ENV_LABEL` | enum(development\|staging\|production) | — | never | #309 | — |
| `BILLING_SUPPLIER_LEGAL_NAME` | string | — | never (issuing an invoice in production refuses while unset) | #253 | — |
| `BILLING_SUPPLIER_ADDRESS` | string | — | never | #253 | — |
| `BILLING_SUPPLIER_GSTIN` | GSTIN | — | never (issuing an invoice in production refuses while unset) | #253 | — |
| `BILLING_INVOICE_SERIES` | string (1-3 capitals) | `CD` | never (defaults to CD) | #253 | — |
| `BILLING_SAC` | string (99xxxx) | `998314` | never (defaults to 998314) | #253 | — |
| `ADAPTER_PRIVATE_FIXTURES_DIR` | path | — | never | #371 | — |
| `RESEARCH_EVAL_PRIVATE_DIR` | path | — | never | #899 | — |
| `CORPUS_OCR_ENABLED` | boolean | `false` | never (off unless set) | #1030 | — |
| `CORPUS_OCR_DAILY_PAISE` | integer (1-100000000) | `500000` | never (defaults to 500000) | #1030 | — |
| `EMBED_PROVIDER` | enum(mock\|bge-m3) | `mock` | never (defaults to mock) | #1198 | — |
| `BGE_M3_URL` | url | — | EMBED_PROVIDER=bge-m3 | #1198 | — |
| `BGE_M3_TOKEN` | secret | — | never | #1198 | — |
| `ALLOW_PREVIEW_SELF_HOSTED_EMBED` | boolean | `false` | never (preview only) | #1198 | — |
| `EMBED_BATCH_SIZE` | integer (1-256) | `32` | never (defaults to 32) | #1198 | — |
| `ALTERLAB_API_KEY` | secret | — | never (the mock provider is used when unset) | #479 | — |
| `DATA_OPS_SLACK_WEBHOOK_URL` | secret | — | never (alerts are logged when unset) | #515 | — |
| `DATA_OPS_ALERT_EMAIL` | email | — | never (alerts are logged when unset) | #515 | — |
| `FETCH_DELEGATED_CAPTCHA_PER_HOUR` | integer (1-1000) | `10` | never (defaults to 10) | #479 | — |
| `BUSINESS_FOUNDER_EMAILS` | list (comma-separated emails) | — | never (set per deployment) | #519 | — |
| `BUSINESS_INFRA_COST_PAISE_MONTHLY` | integer (paise) | `0` | never (defaults to 0) | #519 | — |
| `BUSINESS_COST_PER_USER_ALERT_PAISE` | integer (paise) | `4000` | never (defaults to 4000) | #519 | — |
| `BUSINESS_USD_INR` | number (INR per USD) | `85` | never (defaults to 85) | #519 | — |
| `EMAIL_PROVIDER` | enum(console\|ses\|smtp) | `console` | never (defaults to console) | #23 | — |
| `SES_REGION` | string | — | EMAIL_PROVIDER=ses | #23 | #110 |
| `SES_ACCESS_KEY_ID` | string | — | EMAIL_PROVIDER=ses | #23 | #110 |
| `SES_SECRET_ACCESS_KEY` | secret | — | EMAIL_PROVIDER=ses | #23 | #110 |
| `SMTP_URL` | secret url | dev placeholder (non-prod only) | EMAIL_PROVIDER=smtp | #23 | #110 |
| `SMS_PROVIDER` | enum(console\|msg91) | `console` | never (defaults to console) | #503 | — |
| `SMS_AUTH_KEY` | secret | — | SMS_PROVIDER=msg91 | #503 | — |
| `SMS_SENDER_ID` | string | — | SMS_PROVIDER=msg91 | #503 | — |
| `SMS_DLT_ENTITY_ID` | string | — | SMS_PROVIDER=msg91 | #503 | — |
| `SMS_OTP_TEMPLATE_ID` | string | — | SMS_PROVIDER=msg91 | #503 | — |
| `AI_PROVIDER` | enum(mock\|bedrock\|sarvam\|chatgpt-plan) | `mock` | never (defaults to mock) | #44 | — |
| `BEDROCK_REGION` | string | `ap-south-1` | AI_PROVIDER=bedrock | #44 | #112 |
| `BEDROCK_ACCESS_KEY_ID` | string | — | AI_PROVIDER=bedrock | #44 | #112 |
| `BEDROCK_SECRET_ACCESS_KEY` | secret | — | AI_PROVIDER=bedrock | #44 | #112 |
| `BEDROCK_MODEL_ID` | string | — | AI_PROVIDER=bedrock | #44 | #112 |
| `BEDROCK_DRAFTING_MODEL_ID` | string | — | never (optional with AI_PROVIDER=bedrock) | #44 | #112 |
| `AI_MAX_CONCURRENCY_PER_WORKSPACE` | integer (1-32) | `4` | never (defaults to 4) | #44 | — |
| `SARVAM_NO_TRAINING_CONFIRMED` | literal(true) | — | NODE_ENV=production and AI_PROVIDER=sarvam | #44 | #113 |
| `SARVAM_API_KEY` | secret | — | AI_PROVIDER=sarvam | #44 | #113 |
| `CHATGPT_PLAN_TOKEN_FILE` | string | — | AI_PROVIDER=chatgpt-plan | #1165 | — |
| `CHATGPT_PLAN_MODEL` | string | — | AI_PROVIDER=chatgpt-plan | #1165 | — |
| `CHATGPT_PLAN_CLIENT_ID` | string | — | never (optional with AI_PROVIDER=chatgpt-plan) | #1165 | — |
| `CITATION_RESOLVER` | enum(corpus\|mock\|indian-kanoon) | `corpus` | never (defaults to corpus) | #77 | — |
| `INDIAN_KANOON_API_TOKEN` | secret | — | CITATION_RESOLVER=indian-kanoon | #77 | #114 |
| `STORAGE_PROVIDER` | enum(minio\|s3) | `minio` | never (defaults to minio) | #21 | — |
| `S3_ENDPOINT` | url | `http://localhost:9000` (non-prod only) | STORAGE_PROVIDER=minio | #21 | — |
| `S3_REGION` | string | `ap-south-1` | never (defaults to ap-south-1); India only unless `AWS_REGION_OVERRIDE_ACK` | #21 | — |
| `S3_BUCKET` | string | `causedeck-dev` (non-prod only) | always (dev default outside production) | #21 | — |
| `S3_ACCESS_KEY` | secret | dev placeholder (non-prod only) | always (dev default outside production) | #21 | #116 |
| `S3_SECRET_KEY` | secret | dev placeholder (non-prod only) | always (dev default outside production) | #21 | #116 |
| `CORPUS_STORAGE_PROVIDER` | enum(same\|s3) | `same` | never (defaults to same) | #1275 | — |
| `CORPUS_S3_ENDPOINT` | url | — | CORPUS_STORAGE_PROVIDER=s3 (for R2 or B2) | #1275 | — |
| `CORPUS_S3_BUCKET` | string | — | CORPUS_STORAGE_PROVIDER=s3 | #1275 | — |
| `CORPUS_S3_REGION` | string | `auto` | never (defaults to auto) | #1275 | — |
| `CORPUS_S3_ACCESS_KEY` | secret | — | CORPUS_STORAGE_PROVIDER=s3 | #1275 | #107 |
| `CORPUS_S3_SECRET_KEY` | secret | — | CORPUS_STORAGE_PROVIDER=s3 | #1275 | #107 |
| `BILLING_PROVIDER` | enum(mock\|razorpay) | `mock` | never (defaults to mock) | #28 | — |
| `RAZORPAY_KEY_ID` | string | — | BILLING_PROVIDER=razorpay | #28 | #111 |
| `RAZORPAY_SECRET` | secret | — | BILLING_PROVIDER=razorpay | #28 | #111 |
| `RAZORPAY_WEBHOOK_SECRET` | secret | — | BILLING_PROVIDER=razorpay | #28 | #111 |
| `AUTH_GOOGLE_ENABLED` | boolean | `false` | never (defaults to false) | #12 | — |
| `GOOGLE_CLIENT_ID` | string | — | AUTH_GOOGLE_ENABLED=true | #12 | #109 |
| `GOOGLE_CLIENT_SECRET` | secret | — | AUTH_GOOGLE_ENABLED=true | #12 | #109 |
| `SENTRY_ENABLED` | boolean | `false` | never (defaults to false) | #13 | — |
| `SENTRY_DSN` | url | — | SENTRY_ENABLED=true | #13 | #115 |
| `NEXT_PUBLIC_APP_URL` | url | `http://localhost:3000` (non-prod only) | NODE_ENV=production | #10 | — |
| `NEXT_PUBLIC_SUPPORT_WHATSAPP` | string (E.164) | — | never | #94 | — |
| `KILL_*` | boolean | — | never | #22 | — |
