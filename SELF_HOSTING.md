# Self-hosting Lunal

Lunal is three deployable pieces. Every variable is documented in [`core/.env.example`](core/.env.example), [`web/.env.example`](web/.env.example) and [`landing/.env.example`](landing/.env.example).

**Core (API).** Any Node 22+ host with Postgres, such as Railway or Render.

Message search needs [`pg_trgm`](https://www.postgresql.org/docs/17/pgtrgm.html). Before deploying, check that the migration role can install it (usually `CREATE` on the database), or ask the database owner to install it in Lunal's schema.

For example, with `?schema=lunal` in `DATABASE_URL`, create the `lunal` schema first and install the extension with `CREATE EXTENSION pg_trgm WITH SCHEMA lunal`. If it already lives in another schema such as `extensions`, `CREATE EXTENSION IF NOT EXISTS` leaves it there. The index build fails if the migration can't find the `gin_trgm_ops` operator class. Ask the database owner to check schema visibility or use a dedicated database before retrying.

```sh
pnpm install --frozen-lockfile
pnpm build:core      # builds @lunal/shared and core
pnpm db:deploy       # applies migrations
pnpm start:core
```

| Variable | Needed | What it's for |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Postgres. |
| `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY` | Yes | Sign-in. |
| `CREDENTIALS_ENCRYPTION_KEY` | Yes | 32 random bytes, base64. Encrypts provider keys and agent logins. Never rotate it without re-encrypting. |
| `WEB_ORIGINS` | Yes | The app's origin first, then the website's if it sells licenses. |
| `SANDBOX_API_URL` | Yes | This server's public URL, as sandboxes reach it. |
| `TRUST_PROXY` | Behind a proxy | `1` on Railway, Render and similar. |
| `PREVIEW_BASE_URL` | For previews | A wildcard DNS record (`*.preview.example.com`) pointing at core. |
| `GITHUB_APP_*` | For GitHub | A GitHub App to clone repos and open PRs (all of its values or none). |
| `R2_*` | Recommended | Cloudflare R2 for uploads (students' documents too), daemon binaries and saved work (all of its values or none). |
| `BILLING_ENABLED`, `POLAR_*`, `TIUN_*` | No | Paid licenses through Polar, Tiun or both. Off: anyone can start tasks. |
| `RESEND_API_KEY`, `EMAIL_FROM` | No | Emails students about their free year, through Resend (both or neither). |
| `ADMIN_API_KEY` | No | Turns on the admin API at `/admin/v1`. |

**Recovering a failed message search index build.** PostgreSQL can [wait for open transactions](https://www.postgresql.org/docs/17/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY) during a concurrent build. If `20261225195100_index_task_message_content` failed, fix the cause first. Check the index in the schema that contains Lunal's `TaskMessage` table. The examples use Prisma's default schema, `public`. For `?schema=lunal` in `DATABASE_URL`, replace `"public"` with `"lunal"` in both SQL statements.

```sql
SELECT indisvalid FROM pg_index
WHERE indexrelid = to_regclass('"public"."TaskMessage_content_trgm_idx"');
```

If the result is false, run `DROP INDEX CONCURRENTLY IF EXISTS "public"."TaskMessage_content_trgm_idx";` outside a transaction. If there is no row, skip the drop. If the index is valid, stop and [reconcile the migration history](https://www.prisma.io/docs/orm/prisma-migrate/workflows/patching-and-hotfixing) before continuing.

Once the failed build has left no index, mark it rolled back and retry from the repository root.

```sh
pnpm --filter core exec prisma migrate resolve --rolled-back 20261225195100_index_task_message_content
pnpm db:deploy
```

**Web (app).** A static build. In production it's a Cloudflare Worker serving `web/dist` (`web/wrangler.jsonc`):

```sh
cd web && pnpm run build:cloudflare && npx wrangler deploy
```

Set `VITE_API_URL` (core's URL plus `/api`) and `VITE_CLERK_PUBLISHABLE_KEY` at build time. The hosted values are in `web/.env.production`.

Optional: Clerk through the app's own domain, so a sign-in started in an app's built-in browser (X, Instagram) that comes back to another one starts again there instead of ending on a Clerk error. It needs a production Clerk instance. In this order:

1. Set `CLERK_PUBLISHABLE_KEY` in `web/wrangler.jsonc`, deploy, and add the secret: `npx wrangler secret put CLERK_SECRET_KEY`.
2. At Google, GitHub and Apple, add the callback `https://<app>/__clerk/v1/oauth_callback`.
3. In Clerk → Domains → Frontend API, set the proxy URL to `https://<app>/__clerk`.
4. Build the app with `VITE_CLERK_PROXY_URL=https://<app>/__clerk`, and the website with `PUBLIC_CLERK_PROXY_URL` set to the same. People signed in to the web app may have to sign in again.

**Landing (website).** Optional. An Astro site on Cloudflare Workers (`landing/wrangler.jsonc`), built with `pnpm run build:cloudflare` in `landing/`.

**Sandbox image.** `.github/workflows/sandbox-image.yml` builds and publishes [`core/sandbox-image/Dockerfile`](core/sandbox-image/Dockerfile). Set `SANDBOX_IMAGE` to use your own build instead of the public one.
