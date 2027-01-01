# tiun MCP server

The tiun MCP server (`https://mcp.tiun.business/`) gives agents access to the user's tiun providers and products during integration. It replaces copy-paste of `snippetId` and `productId` strings with direct lookups against the dashboard.

> The trailing slash matches the upstream docs. Both forms (`https://mcp.tiun.business` and `https://mcp.tiun.business/`) resolve to the same endpoint.

## What it can do

**Read the account.** Which providers the user has. The same `providerId` appears once per environment, and each row has that environment's snippet ID and product catalog (every product's ID, pricing type and price). And the tax categories a product can be filed under, with guidance for choosing between them.

**Read analytics.** Payments, revenue, time-based sessions, and customers. Read-only. Results are in UTC.

**Create and edit products.** One-time and subscription products can be created and edited, so a missing product doesn't have to interrupt the integration. Editing covers name and pricing, and for a one-time product repeatability and expiry. Time-based products are read-only here — they are created and edited in the dashboard.

The exact call signatures live in the MCP itself; read them there rather than assuming a shape. What the MCP cannot tell you is when *not* to call it, so:

**Writes land in a real account, and the account is the user's, not yours.**

- Confirm the exact change with the user — name, price, interval, tax category, environment — and get an explicit yes before writing. Every time, not once per session. For a one-time product there is no interval; also confirm whether **Repeat purchases** and **Limited access** should be on (see below).
- Default to sandbox. Writing to live is a deliberate choice the user makes out loud.
- Never invent a price, name or interval. Take them from the user or from explicit values already in the project, and ask when you have neither.
- Pricing type is fixed at creation. Nothing converts a one-time product into a subscription or back — an edit aimed at the wrong type is refused, not converted.
- There is no idempotency key: creating twice creates two products. Check the catalog for an existing match first.
- Nothing can be deleted, archived or deactivated through the MCP. A write cannot be undone from here.

**A tax category is required on creation, has no default, and can never be changed.** Take it from the account's own list rather than guessing — it determines how the product is taxed. That list is closed: if the product genuinely fits none of the categories, do **not** pick the nearest one. Abandon the create and send the user to `https://my.tiun.business` → new product → **Product type** → "Not on the list? Tell us what you sell" to describe it; tiun reviews it and gets back to them. Creating a product under an approximate category is worse than not creating it: the only remedy is archiving it in the dashboard and creating a replacement, and archiving is one-way — there is no restore or re-activate.

## Detection

Check whether the tiun MCP server is connected in your session — if it is, tools for reading the user's providers and products are available to you.

States:

- **Present and authed** → use it.
- **Present but unauthed** → prompt the user to authenticate once. If declined, proceed in manual mode.
- **Absent** → offer to install (below). If declined, proceed in manual mode.

## Reading a product's type

Each product the MCP reports carries a **`pricingType`** — the only reliable signal of what kind of product it is, and the thing that decides which SDK entry point you generate:

| `pricingType` | Mode | Entry point |
|---|---|---|
| `'Subscription'` | Subscription | `tiun.checkout({ productId })` |
| `'OneTime'` | One-time purchase | `tiun.checkout({ productId })` |
| `'TimeBased'` | Time-based | `tiun.start()` |

**The `productId` prefix does not tell you the type** — `p-live-...` / `p-test-...` encode the *environment* only. `Subscription` and `OneTime` share an entry point, so `pricingType` is the only thing that distinguishes them, and the difference matters: a subscription grants a renewable entitlement that can lapse. A one-time purchase is permanent and bought once per customer **by default**. **Limited access** adds an end date, and **Repeat purchases** allows another purchase per `referenceId`. `pricingType: 'OneTime'` does not tell you whether either is on. Read `oneTime.isRepeatable` and `oneTime.expiry` from `get_products`. See [one-time.md](one-time.md).

A product's price arrives in the block matching its pricing type, and each type has its own shape — the MCP documents them, so read the response rather than assuming a field. What matters when you report a price back to the user is that the three are not interchangeable: a one-time fee is charged once, a subscription price recurs on its interval, and a time-based fee is metered usage against a monthly cap. Never present a time-based fee as a subscription price.

## What a product needs before you create one

The exact call signature is the MCP's to define, but the fields come from the dashboard form and do not vary. Collect them from the user *before* calling a create tool — an abandoned half-specified create still leaves a product behind.

| Type | Fields |
|---|---|
| **Subscription** | Name (shown at checkout), interval as a **count + unit** (daily / weekly / monthly / yearly — "every 3 months" is 3 × monthly), price charged at each interval start, and optionally a trial |
| **One-time** | Name and price. No interval, no trial. Optional switches, set in the dashboard or with the MCP: **Repeat purchases** (buy again, once per `referenceId`; the price is charged each time) and **Limited access** (access ends a count of days, weeks, months, or years after the day of purchase; nothing renews). The two combine. |
| **Time-based** | Name, interval **1 minute only**, interval fee, and a monthly limit capping charges per calendar month. **Dashboard-only** — the MCP cannot create or edit these |

Names are 1–36 characters.

Two that are easy to get wrong:

- **A trial is two values, not a flag** — a trial length *and* a trial amount. Ask for both, or don't offer one.
- **Time-based intervals are 1 minute only.**

Plus the tax category — required, no default, permanent (above).

On update, the access settings are replaced, so pass the current repeat and expiry values from `get_products`. Leaving out the expiry clears it.

## Tax behavior

Subscription and one-time products have a tax behavior setting: `Auto` (default), `Inclusive`, or `Exclusive`. The dashboard labels them Automatic, Include tax, and Exclude tax. `Auto` uses the end customer's location and applies that region's usual convention.

On create, `taxBehavior` is optional. Leave it on `Auto` and do not ask the user to confirm it. On both update tools it is required: pass the current value from `get_products` unless the user explicitly asks to change it. Set `Inclusive` or `Exclusive` only when the user explicitly says prices should include or exclude tax.

| The user says | `taxBehavior` |
|---|---|
| "price includes VAT" | `Inclusive` |
| "tax on top" | `Exclusive` |
| "prices excluding tax" | `Exclusive` |

## Inventory is not intent

The MCP returns what *exists* in the user's account. It does **not** report what they want to build. Always confirm integration mode and chosen products with the user — see [discovery.md](discovery.md) Step 0b and 0c.

A single-type catalog is a reasonable **default to confirm**, not a decision: "I see only one-time products — wire that up, or set up subscriptions first?" A mixed catalog means ask open-ended.

## Sandbox and live are two rows for the same provider

`providerId` is the same in sandbox and live. Every other id (snippet ID, products, and the rest) differs per environment. Sandbox and live are isolated environments running in parallel, and both can be in use at once — sandbox for local testing and staging/test environments, live for production. The MCP returns one row per environment for that `providerId`.

- Use the **sandbox row + sandbox snippet ID + `sandbox: true`** for local development (live is hard-blocked on `localhost`).
- Use the **live row + live snippet ID** (no `sandbox` flag) for production deploys.
- In React Native, the same pairing applies, but the environment is selected with `host` (`https://api-sandbox.tiun.live` for sandbox, omitted for live) — see [react-native.md](react-native.md).

Ground discovery questions in inventory — e.g. "You have both a sandbox and a live environment set up. Should I use sandbox for local testing?" — rather than asking blind.

## Install

### Quickstart (recommended)

Install the skill — it works with any agent that supports the Agent Skills standard, and needs Node.js 18+. When you run the install yourself:

```bash
npx skills add https://mcp.tiun.business -y
```

When you hand the command to the user, omit `-y`: `npx skills add https://mcp.tiun.business`.

Then add the MCP server in the agent's MCP settings (Cursor: Settings → MCP; Claude Code: `claude mcp add ...`; etc.). Other installers — `gh skill`, the Claude Code plugin marketplace, a Cursor remote rule, or copying the skill in by hand — are listed in the [repo README](https://github.com/tiun-app/skills#installing).

### Universal config (works for any MCP-compatible client)

```json
{
  "mcpServers": {
    "tiun": {
      "type": "http",
      "url": "https://mcp.tiun.business/"
    }
  }
}
```

Paste this into your client's MCP config file. The exact location depends on the client.

### If the client cannot complete browser sign-in

Some agents cannot run the OAuth browser flow against a remote MCP server. Proxy it locally with `mcp-remote` instead of falling back to manual mode:

```json
{
  "mcpServers": {
    "tiun": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.tiun.business/"]
    }
  }
}
```

Needs Node installed; it opens a browser window to authenticate on first connect.

### Per client

- **Claude Code:** the [tiun-app/skills plugin](https://github.com/tiun-app/skills) auto-wires this MCP via the repo's `.mcp.json` when you run `/plugin install tiun-sdk@tiun-sdk`. To add manually: `claude mcp add tiun https://mcp.tiun.business/ --transport http` (verify the flag against your Claude Code version's `mcp add --help`).
- **Cursor:** Settings → MCP → "Add new MCP server" → paste the JSON block above. Or merge into `~/.cursor/mcp.json`.
- **OpenAI Codex:** add the universal config block to your Codex MCP config (typically under `~/.codex/`). See the Codex docs for the exact path.
- **Gemini CLI:** add the universal config to the Gemini MCP config. See the Gemini CLI docs.
- **Other MCP-compatible clients:** use the universal config above with your client's MCP config path.

## On first call

The user is prompted to authenticate against `my.tiun.business` if they haven't already. Subsequent calls reuse the session.

When the user connects and authorizes the tiun MCP, they choose which providers the connection can access. Reading the account uses the Viewer role. Creating and editing products uses the Admin role. If the provider they want is missing from `get_providers`, or a call says that provider was not selected, tell them to reconnect the tiun MCP and select it: "Please reconnect the tiun MCP and select the <name> provider so I can access it."

Analytics uses the optional `mcp:analytics.read` scope, shown on the consent screen as "See your business analytics". If the user didn't allow it, tell them to reconnect the tiun MCP and add it.

## What to do if MCP is absent and the user declines to install

Proceed in **manual mode**: ask the user directly for `snippetId`, `productId`(s), and sandbox/live. See [discovery.md](discovery.md) for the manual-mode question scripts.
