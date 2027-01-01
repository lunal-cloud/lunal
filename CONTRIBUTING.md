# Contributing to Lunal

Thanks for helping out. This guide covers how to get Lunal running locally, how the repo is laid out, and what a pull request needs before it's merged.

For anything bigger than a small fix, please [open an issue](https://github.com/lunal-cloud/lunal/issues/new/choose) first so we can agree on the approach before you put time into it.

## Prerequisites

- **Node.js 24 LTS.** Some dependencies need Node 24, so use it rather than 22.
- **pnpm 10**. Run `corepack enable` and the version in `package.json` (`packageManager`) is used automatically. If your Node has no Corepack, install it with `npm install -g corepack` first.
- **Bun**, to run the daemon (`daemon/`) locally, and to compile the daemon for Vercel sandboxes when R2 isn't set up.
- **macOS or Linux.** On Windows, use WSL: some package scripts use POSIX shell syntax.
- A **[Clerk](https://clerk.com)** application (the free tier is enough) for sign-in.
- An account with a **sandbox provider** (E2B, Modal, Daytona or Vercel), to run tasks end to end.

## Repository layout

| Folder    | What it is                                                                                     | Runs on              |
| --------- | ---------------------------------------------------------------------------------------------- | -------------------- |
| `web/`    | The app (React, Vite, Tailwind). Served on `localhost:3000`.                                   | Browser              |
| `core/`   | The API server (Express, Prisma, Postgres) on `localhost:4000`. Starts sandboxes and talks to their daemons. | Node |
| `daemon/` | Runs inside each sandbox: drives the coding agents, terminals and files for core.              | Bun                  |
| `shared/` | Types and protocol code shared by web, core and the daemon (`@lunal/shared`).                  | Anywhere             |
| `cli/`    | `lunal-cli` on npm: signs agents in with your own plans.                                       | Node                 |
| `landing/`| The website, lunal.cloud (Astro).                                                              | Cloudflare           |
| `mobile/` | The mobile app (Expo, React Native). Start it with `pnpm dev:mobile`.                          | iOS and Android      |
| `desktop/`| The desktop app: `web/` in Electron. Start it with `pnpm dev:desktop`, beside `pnpm dev`.      | macOS, Windows and Linux |

## Local setup

```sh
pnpm dev:setup          # installs, creates the .env files, starts the database, migrates
pnpm dev                # web on http://localhost:3000, core on http://localhost:4000
```

`pnpm dev:setup` fills in everything it can: a new `CREDENTIALS_ENCRYPTION_KEY`, and `DATABASE_URL` and `SHADOW_DATABASE_URL` for the local database it starts. It never asks for your Clerk keys. Add those yourself, from dashboard.clerk.com → your app → API keys:

- `core/.env`: `CLERK_SECRET_KEY` and `CLERK_PUBLISHABLE_KEY`
- `web/.env`: `VITE_CLERK_PUBLISHABLE_KEY`, the same publishable key (never the secret one: anything `VITE_` is sent to the browser)

It's safe to run again: it only fills in what's missing and never changes a value you've set, except to point the database URLs at where the local database is running. Flags: `--skip-install`, `--skip-db`.

When something doesn't work, run:

```sh
pnpm dev:doctor         # checks tools, dependencies, .env files, the database and ports
```

It changes nothing, says what's missing and how to fix it, and exits with an error if the app can't run.

Every other variable is optional and documented in `core/.env.example`. Day to day, `pnpm db:start` and `pnpm db:stop` start and stop the local database.

<details>
<summary>Setting up by hand instead</summary>

```sh
pnpm install            # also builds @lunal/shared and generates the Prisma client
cp core/.env.example core/.env
cp web/.env.example web/.env
```

- In `core/.env`, set `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY` and `CREDENTIALS_ENCRYPTION_KEY` (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`).
- In `web/.env`, set `VITE_CLERK_PUBLISHABLE_KEY` to the same publishable key.
- Start the database in its own terminal the first time, so it prints its URLs: `cd core && PORT= pnpm exec prisma dev --name cloud`. (`PORT=` matters: `prisma dev` would otherwise take core's `PORT` from `core/.env` as its own.) Copy the database URL into `DATABASE_URL` and the shadow database URL into `SHADOW_DATABASE_URL`, then stop it and use `pnpm db:start` from then on.
- Apply the migrations with `pnpm db:migrate`.

</details>

### Running tasks end to end

Sandboxes run in your provider's cloud, so their daemon must be able to reach core. Expose core with a tunnel and set `SANDBOX_API_URL` in `core/.env`:

```sh
cloudflared tunnel --url http://localhost:4000   # or: ngrok http 4000
```

To run the daemon by hand against your local core, for one of your sandboxes:

```sh
pnpm --filter core daemon:run <sandboxId>   # optionally a core URL after the id
```

It hands the daemon its sandbox's token without showing it, so the token never lands in your terminal or shell history.

## Before you open a pull request

Run the checks before you push:

```sh
pnpm check              # typecheck the workspace, lint, check formatting, and run tests
pnpm build              # optional: build every package that has a build script
```

Run individual checks with `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and `pnpm test`. Use `pnpm format` to format changed JavaScript and TypeScript files.

### Tests

Tests use [Vitest](https://vitest.dev), with one config at the root (`vitest.config.mts`) and a project for each of `shared`, `core`, `web`, `daemon`, `desktop` and `scripts` (the contributor scripts).

- Put tests in the package's `test/` folder, named `*.test.ts`. They stay out of `src/`, so no build ships them.
- `pnpm test` runs everything once; `pnpm test:watch` reruns on change; `pnpm test --project core` runs one package. Run them from the repo root (or with `pnpm -w test`).
- Test behaviour through a module's exports, and prefer pure functions that need no network, database or sandbox. Core's tests run with stand-in environment variables (`core/test/setup.ts`), whatever is in your shell or `core/.env`.
- The daemon's tests run under Node, so they cover modules that don't call Bun's own APIs.

A bug fix should come with a test that fails without it, wherever that's practical.

### Database changes

Change `core/prisma/schema.prisma`, then create a migration with a descriptive name:

```sh
pnpm --filter core db:migrate --name what_changed
```

Commit the schema and the new folder under `core/prisma/migrations/` together. Don't edit a migration that's already on `main`.

## Pull requests

- Branch from `main` and keep each pull request to one change.
- Write commit messages and the PR title the way the history reads: a short sentence on what changes for the user, optionally prefixed by the area (`Desktop: set the wallpaper on the running desktop`).
- If the change is visible to users, add a bullet to the top section of `CHANGELOG.md` in the same plain style, or leave a note in the PR and a maintainer will. Releases and version bumps are done by maintainers.
- For UI changes, attach before and after screenshots or a short recording.
- `pnpm check` and CI must pass.

## Reporting bugs

Open bugs and feature requests with the [issue templates](https://github.com/lunal-cloud/lunal/issues/new/choose).

## License

Lunal is licensed under [FSL-1.1-MIT](LICENSE.md). By contributing, you agree that your contributions are licensed under the same terms.
