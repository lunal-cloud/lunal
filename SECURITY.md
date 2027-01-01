# Security policy

Lunal runs coding agents in cloud sandboxes on behalf of its users and holds their GitHub access, agent logins and API keys. We take reports about any of that seriously, and we're grateful to everyone who reports responsibly.

## Supported versions

Security fixes go into `main` and ship in the next release of the app at [app.lunal.cloud](https://app.lunal.cloud). Lunal is in beta, so only the latest release is supported.

| Version | Supported |
| --- | --- |
| `main` and the latest release | Yes |
| Older releases, including self-hosted installs that haven't updated | No |

If you self-host, update to the latest release to get fixes. A self-hosted install doesn't update itself.

## Reporting a vulnerability

**Don't report vulnerabilities in public issues, pull requests, discussions or on Discord.** The repository is public, and so is anything posted there.

Report privately through GitHub: go to the [Security tab](https://github.com/lunal-cloud/lunal/security) and choose **Report a vulnerability** ([direct link](https://github.com/lunal-cloud/lunal/security/advisories/new)). Only the maintainers can see the report.

A good report includes:

- what's affected (a component, route or file) and the commit or release you tested
- what an attacker could do, and what access they need to start with: none, a signed-in account, or code running in their own sandbox
- steps to reproduce, and a proof of concept if you have one
- whether you tested on app.lunal.cloud or on your own install

Test against your own account and your own install. Don't access other users' data, run tests that degrade the service for others (such as load or denial-of-service tests against app.lunal.cloud), or try to escape a provider's sandbox. If you come across someone else's data by accident, stop, don't keep it, and tell us in your report.

### In scope

- **Cross-user access:** reaching another user's tasks, sandboxes, previews, desktops, files, credentials or GitHub repositories.
- **Authentication and authorization:** bypassing sign-in, a blocked account, sandbox tokens, preview or desktop links, or the admin API.
- **Credential exposure:** agent logins, API keys, GitHub tokens or `CREDENTIALS_ENCRYPTION_KEY` leaking into logs, responses, the browser, another sandbox, or a process that shouldn't have them.
- **Core availability:** a single request, or code in a user's own sandbox, that crashes core or exhausts its memory or CPU for everyone (for example through the preview gateway, WebSocket upgrades, search and replace, or daemon messages).
- **Web app:** XSS, CSRF, clickjacking, open redirects, or anything that makes the app approve agent actions the user didn't approve.
- **Webhooks:** forging or replaying Clerk, GitHub, Polar or Tiun webhooks.
- **The daemon protocol:** a sandbox or daemon getting core to act outside that sandbox's own task and user.
- **Supply chain:** weaknesses in the GitHub Actions workflows, the published sandbox image, daemon binaries, or the `lunal-cli` package on npm.

### Out of scope

- What an agent does inside your own sandbox. Running arbitrary code there is the product; it becomes a vulnerability only if it reaches outside that sandbox or your account.
- Vulnerabilities in a sandbox provider (E2B, Modal, Daytona, Vercel and others), in Clerk, GitHub, Polar or Tiun, or in the agent CLIs themselves. Report those to the vendor. Tell us too if Lunal's use of them makes it worse.
- Self-hosted installs that are misconfigured, out of date, or exposed differently from the [self-hosting guide](SELF_HOSTING.md).
- Attacks that need physical access, a compromised device or browser extension, or a stolen session.
- Volumetric denial of service, rate limiting without a demonstrated impact, and social engineering.
- Automated scanner output, missing headers, or version disclosure without a demonstrated impact.

## What happens next

1. We acknowledge your report within **5 working days**.
2. We confirm the issue and its severity, or explain why we don't consider it a vulnerability, within **10 working days**. We may ask you for more detail.
3. We fix it in a private fork when that's needed, and keep you updated until it's released.
4. After the fix is live on app.lunal.cloud and in a release, we publish a GitHub Security Advisory, with a CVE where it applies, so self-hosters know to update.

Please keep the details private until the advisory is published. If a fix will take more than 90 days, we'll agree a disclosure date with you.

## Recognition

We credit reporters in the advisory and the changelog, unless you'd rather stay anonymous. Lunal doesn't run a paid bug bounty.

## Security practices for contributors

- Never commit secrets, real tokens or users' data, and don't paste them into issues, pull requests or test fixtures. Use obviously fake values.
- Treat everything from a sandbox, daemon, webhook, browser or provider as untrusted. Validate it with zod before use, and keep parsing it, such as `new URL()` or `JSON.parse`, inside error handling so bad input can't crash core.
- Every route and service that loads a task, chat, sandbox or credential checks that it belongs to the signed-in user.
- Store credentials only through the credential service, which encrypts them, and keep them out of logs, errors, URLs and command lines. Don't widen what `core/src/lib/redact-logs.ts` lets through.
- Build shell commands with the existing quoting helpers, never by joining strings with user input.
- Compare secrets and tokens with `crypto.timingSafeEqual`.
- Run user-supplied patterns, such as regular expressions, in the sandbox rather than on core's event loop.
- In the web app, don't render untrusted content as HTML (`dangerouslySetInnerHTML`, `innerHTML`), and don't use `eval` or `new Function`.
- Workflows get read-only permissions unless a step needs to write, and third-party actions are pinned to a commit SHA.
- If your change touches any of the above, say so in the pull request.
