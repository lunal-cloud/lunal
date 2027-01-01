import 'dotenv/config'
import { z } from 'zod'

const csv = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.url()).min(1))

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().min(1),
    /** Maximum connections in the Postgres pool. Defaults to pg's default (10), or 1 for local `prisma dev`. */
    DATABASE_POOL_MAX: z.coerce.number().int().positive().optional(),

    /** Clerk keys. Optional: without both, the server still runs (health) and signed-in routes answer 503. */
    CLERK_SECRET_KEY: z.string().trim().startsWith('sk_').optional(),
    CLERK_PUBLISHABLE_KEY: z
      .string()
      .trim()
      .regex(/^pk_(test|live)_/)
      .refine(
        (key) =>
          Buffer.from(key.split('_')[2] ?? '', 'base64')
            .toString()
            .endsWith('$'),
        'not a valid Clerk publishable key',
      )
      .optional(),
    /**
     * Key for the admin API (/admin/v1), sent as `Authorization: Bearer <key>` by the
     * admin dashboard's server. At least 32 characters. Unset: the admin API is off.
     */
    ADMIN_API_KEY: z.string().trim().min(32, 'must be at least 32 characters').optional(),
    /** PEM public key for networkless JWT verification (Clerk dashboard → API keys). */
    CLERK_JWT_KEY: z.string().optional(),
    /** Svix signing secret for /api/webhooks/clerk. Webhooks are disabled without it. */
    CLERK_WEBHOOK_SIGNING_SECRET: z.string().startsWith('whsec_').optional(),

    /**
     * Payments on or off. false hides the Self-host plan and lets anyone start
     * tasks, even with Polar's or Tiun's keys set (for local development).
     */
    BILLING_ENABLED: z
      .enum(['true', 'false', '1', '0'])
      .default('true')
      .transform((value) => value === 'true' || value === '1'),

    /**
     * Payments for the Self-host license, through Polar, Tiun or both. With both,
     * Tiun sells in the countries it covers (lib/tiun-countries.ts) and Polar
     * everywhere else. With neither, billing is off and anyone can start tasks
     * (a server run for yourself needs no license). Each needs all three of its values.
     */
    POLAR_ACCESS_TOKEN: z.string().trim().min(1).optional(),
    /** The webhook endpoint's secret, for /api/webhooks/polar. */
    POLAR_WEBHOOK_SECRET: z.string().trim().min(1).optional(),
    /** The Self-host license: a one-time product in Polar. */
    POLAR_SELFHOST_PRODUCT_ID: z.string().trim().min(1).optional(),
    /** Polar's sandbox (test payments) or production. */
    POLAR_SERVER: z.enum(['sandbox', 'production']).default('sandbox'),
    /** Tiun's server key (API & Webhook → API Keys in its dashboard). A secret. */
    TIUN_API_KEY: z.string().trim().min(1).optional(),
    /** The checkout snippet's id (public: the app loads checkout with it). */
    TIUN_SNIPPET_ID: z.string().trim().min(1).optional(),
    /** The Self-host license: a one-time product in Tiun (p-live-… or p-test-…). */
    TIUN_SELFHOST_PRODUCT_ID: z.string().trim().min(1).optional(),
    /** Tiun's sandbox (test payments) instead of live. Its key, snippet and product are separate. */
    TIUN_SANDBOX: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((value) => value === 'true' || value === '1'),

    /** The iOS app's bundle ID: whose Apple sign-ins and purchases these are. */
    APPLE_BUNDLE_ID: z.string().trim().min(1).default('cloud.lunal.app'),
    /**
     * The Sign in with Apple key, to end that sign-in when an account is
     * deleted (Apple asks for it). All three or none; without them it's left.
     */
    APPLE_TEAM_ID: z.string().trim().min(1).optional(),
    APPLE_KEY_ID: z.string().trim().min(1).optional(),
    /** The .p8 file's contents. `\\n` escapes are accepted for single-line env files. */
    APPLE_PRIVATE_KEY: z
      .string()
      .transform((key) => key.replaceAll('\\n', '\n'))
      .optional(),
    /** The app's number in App Store Connect ("Apple ID"). Set: the Self-host plan can be bought in the iOS app, while billing is on. */
    APPLE_APP_ID: z.coerce.number().int().positive().optional(),
    /** The Self-host plan in App Store Connect: a non-consumable in-app purchase. */
    APPLE_SELFHOST_PRODUCT_ID: z.string().trim().min(1).default('cloud.lunal.app.selfhost'),

    /** The Android app's package name: whose Google Play purchases these are. */
    GOOGLE_PLAY_PACKAGE: z.string().trim().min(1).default('cloud.lunal.app'),
    /**
     * A Google service account's JSON key, on one line, let into Play Console.
     * Set: the Self-host plan can be bought in the Android app, while billing is on.
     */
    GOOGLE_PLAY_SERVICE_ACCOUNT: z
      .string()
      .transform((json, ctx) => {
        try {
          return JSON.parse(json) as unknown
        } catch {
          ctx.addIssue({ code: 'custom', message: 'must be the JSON key file’s contents' })
          return z.NEVER
        }
      })
      .pipe(z.object({ client_email: z.string().min(1), private_key: z.string().min(1) }))
      .optional(),
    /** The Self-host plan in Play Console: a one-time product. */
    GOOGLE_PLAY_SELFHOST_PRODUCT_ID: z.string().trim().min(1).default('cloud.lunal.app.selfhost'),

    /** Frontend origins allowed by CORS and accepted as the token's `azp` claim. */
    WEB_ORIGINS: csv.default(['http://localhost:3000']),
    /** Number of reverse proxies in front of the app (for client IPs in rate limiting). */
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    /**
     * Where task previews are served: each gets its own subdomain of this, so a
     * previewed app never shares an origin with Lunal. Point a wildcard DNS
     * record (*.preview.example.com) at this server in production. Defaults to
     * http://preview.localhost:<PORT>, which browsers resolve without DNS.
     */
    PREVIEW_BASE_URL: z.url().optional(),
    /**
     * This server's URL as sandboxes reach it: the daemon in each sandbox dials
     * in here. Must be reachable from the provider's cloud, so in development
     * that's a tunnel (cloudflared, ngrok) to this server, not localhost.
     */
    SANDBOX_API_URL: z.url().optional(),
    /**
     * The sandbox image (core/sandbox-image), as GitHub publishes it: what
     * Modal, Daytona and Vercel sandboxes start from unless the user names
     * another. Must be public.
     */
    SANDBOX_IMAGE: z.string().min(1).default('ghcr.io/rinkitadhana/lunal/sandbox:latest'),

    /**
     * 32-byte key (base64) that encrypts users' provider API keys at rest.
     * Generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
     */
    CREDENTIALS_ENCRYPTION_KEY: z.string().refine((key) => Buffer.from(key, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
    /**
     * E2B template new sandboxes start from, with the daemon preinstalled (see
     * src/scripts/build-e2b-template.ts), as namespace/name. Accounts that can't
     * start it fall back to E2B's base image. Unset: the base image.
     */
    E2B_DESKTOP_TEMPLATE: z.string().min(1).optional(),
    /**
     * The template is resizable (each sandbox picks its size): set by the build
     * script when E2B let it build one. Otherwise it has one fixed size.
     */
    E2B_TEMPLATE_RESIZABLE: z
      .string()
      .optional()
      .transform((value) => value === '1' || value === 'true'),

    /**
     * GitHub App (Settings → Developer settings → GitHub Apps). All four or
     * none; GitHub features are disabled without them.
     */
    GITHUB_APP_SLUG: z.string().min(1).optional(),
    GITHUB_APP_CLIENT_ID: z.string().min(1).optional(),
    GITHUB_APP_CLIENT_SECRET: z.string().min(1).optional(),
    /**
     * Cloudflare R2, for files users upload (the new task page's picture). All
     * four or none; uploads are off without them.
     */
    R2_ACCOUNT_ID: z.string().min(1).optional(),
    R2_ACCESS_KEY_ID: z.string().min(1).optional(),
    R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    R2_BUCKET: z.string().min(1).optional(),
    /**
     * Resend, for the emails Lunal sends itself (a student's free year). Both
     * or neither; without them none are sent. Sign-in codes come from Clerk.
     */
    RESEND_API_KEY: z.string().trim().startsWith('re_').optional(),
    /** Who they're from, on a domain verified in Resend: `Lunal <students@example.com>`. */
    EMAIL_FROM: z.string().trim().includes('@').optional(),
    /**
     * For working on the daemon: a folder of binaries built here (daemon/dist), which sandboxes
     * then download from this server instead of the published ones.
     */
    DAEMON_DIR: z.string().min(1).optional(),
    /** PEM private key. `\\n` escapes are accepted for single-line env files. */
    GITHUB_APP_PRIVATE_KEY: z
      .string()
      .transform((key) => key.replaceAll('\\n', '\n'))
      .optional(),
    /** Must match the app's "Callback URL". Defaults to <first WEB_ORIGIN>/github/callback. */
    GITHUB_APP_CALLBACK_URL: z.url().optional(),

    /**
     * Slack connection feature flag. Defaults off so deployments can ship
     * safely before configuring or enabling the Slack app.
     */
    SLACK_ENABLED: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((value) => value === 'true' || value === '1'),
    /** Slack App credentials (all three or none; Slack stays disabled without them). */
    SLACK_CLIENT_ID: z.string().trim().min(1).optional(),
    SLACK_CLIENT_SECRET: z.string().trim().min(1).optional(),
    SLACK_SIGNING_SECRET: z.string().trim().min(1).optional(),
    /** Must match the app's OAuth Redirect URL. Defaults to <first WEB_ORIGIN>/slack/callback. */
    SLACK_REDIRECT_URL: z.url().optional(),
  })
  .refine(
    (value) => {
      const set = [value.GITHUB_APP_SLUG, value.GITHUB_APP_CLIENT_ID, value.GITHUB_APP_CLIENT_SECRET, value.GITHUB_APP_PRIVATE_KEY]
      return set.every(Boolean) || !set.some(Boolean)
    },
    {
      message: 'Set all of GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_PRIVATE_KEY, or none.',
      path: ['GITHUB_APP_SLUG'],
    },
  )
  .refine(
    (value) => {
      const set = [value.APPLE_TEAM_ID, value.APPLE_KEY_ID, value.APPLE_PRIVATE_KEY]
      return set.every(Boolean) || !set.some(Boolean)
    },
    { message: 'Set all of APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY, or none.', path: ['APPLE_KEY_ID'] },
  )
  .refine(
    (value) => {
      const set = [value.R2_ACCOUNT_ID, value.R2_ACCESS_KEY_ID, value.R2_SECRET_ACCESS_KEY, value.R2_BUCKET]
      return set.every(Boolean) || !set.some(Boolean)
    },
    { message: 'Set all of R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET, or none.', path: ['R2_BUCKET'] },
  )
  .refine((value) => Boolean(value.RESEND_API_KEY) === Boolean(value.EMAIL_FROM), {
    message: 'Set both RESEND_API_KEY and EMAIL_FROM, or neither.',
    path: ['EMAIL_FROM'],
  })
  .refine(
    (value) => {
      const set = [value.SLACK_CLIENT_ID, value.SLACK_CLIENT_SECRET, value.SLACK_SIGNING_SECRET]
      return set.every(Boolean) || !set.some(Boolean)
    },
    { message: 'Set all of SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET, or none.', path: ['SLACK_CLIENT_ID'] },
  )

// Empty values count as unset. Invalid Clerk keys are dropped with a warning
// (auth is then off) instead of stopping the server.
const raw = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ''))
for (const key of ['CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY'] as const) {
  const check = schema.shape[key].safeParse(raw[key])
  if (!check.success) {
    console.warn(`${key}: ${check.error.issues[0]?.message ?? 'invalid'}. Ignoring it; sign-in is disabled.`)
    delete raw[key]
  }
}

const parsed = schema.safeParse(raw)

if (!parsed.success) {
  console.error('Invalid environment configuration:')
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join('.')}: ${issue.message}`)
  }
  process.exit(1)
}

export const env = {
  ...parsed.data,
  PREVIEW_BASE_URL: parsed.data.PREVIEW_BASE_URL ?? `http://preview.localhost:${parsed.data.PORT}`,
}
export const isProduction = env.NODE_ENV === 'production'
/** Both Clerk keys present and valid: sign-in and every authenticated route work. */
export const clerkEnabled = Boolean(env.CLERK_SECRET_KEY && env.CLERK_PUBLISHABLE_KEY)
if (!clerkEnabled) console.warn('Clerk is not configured: signed-in API routes will answer 503.')
/** Slack credentials present and complete (independent of the feature flag). */
export const slackConfigured = Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_SIGNING_SECRET)
/** Slack integration is active only when explicitly enabled AND fully configured. */
export const slackEnabled = env.SLACK_ENABLED && slackConfigured
if (env.SLACK_ENABLED && !slackConfigured) {
  console.warn('SLACK_ENABLED is true, but Slack credentials are not configured: Slack integration is disabled.')
}
