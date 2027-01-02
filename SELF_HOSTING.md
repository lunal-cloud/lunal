# Self-hosting Lunal

Lunal is three deployable pieces. Every variable is documented in [`core/.env.example`](core/.env.example), [`web/.env.example`](web/.env.example) and [`landing/.env.example`](landing/.env.example).

**Core (API).** Any Node 22+ host with Postgres, such as Railway or Render.

```sh
pnpm install --frozen-lockfile
pnpm build:core      # builds @lunal/shared and core
pnpm db:deploy       # applies migrations
pnpm start:core
```

| Variable | Needed | What it's for |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Postgres. |
| `DATABASE_POOL_MAX` | No | Maximum Postgres connections per core process. Use a positive integer. The default is 10, or 1 for the local database started by `pnpm db:start`. |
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
