// Demo content for the hero's interactive preview of the app: threads, their
// chats, the project's files and what the side panels show. Nothing here talks
// to a server; it's a made-up project, `checkout-app`.

import { colour } from '../../lib/colour'

export type AgentName = 'Claude Code' | 'Codex' | 'Gemini' | 'OpenCode'

export interface Chat {
  id: string
  title: string
  agent: AgentName
  /** The user's first message. */
  ask: string
  /** The agent's answer, as trusted HTML. */
  answer: string
  /** Still working: the last step shimmers under the answer. */
  running?: string
  usage?: string
}

export interface Thread {
  id: string
  title: string
  /** The environment it runs in, or its repo when it has none. */
  env?: string
  repo?: string
  /** Its sandbox provider, as in lib/providers.ts. */
  sandbox: string
  /** How long ago it ran. */
  when: string
  chats: Chat[]
}

const usage = (inK: number, out: number, ctx: number) => `${inK}k in · ${out}k out · ${ctx}% context`

export const threads: Thread[] = [
  {
    id: 'flaky',
    title: 'Fix flaky checkout test',
    env: 'checkout-app',
    sandbox: 'Daytona',
    when: '12m',
    chats: [
      {
        id: 'flaky-1',
        title: 'Fix flaky checkout test',
        agent: 'Claude Code',
        ask: 'checkout.spec.ts fails about one run in five on CI. Find out why and fix it.',
        answer: `
          <p class="faded">…so whenever pricing was slow, the test clicked Pay before the total had loaded.</p>
          <h4>What was wrong</h4>
          <p><a data-open="tests/checkout.spec.ts">checkout.spec.ts</a> waited a fixed <strong>500ms</strong> before clicking Pay. The cart total comes from the pricing API, which took up to 900ms on CI, so about one run in five clicked too early.</p>
          <h4>What I changed</h4>
          <ul>
            <li><a data-open="tests/checkout.spec.ts">tests/checkout.spec.ts</a> now waits for the total to read <code>$42.00</code> instead of sleeping.</li>
            <li><a data-open="tests/coupon.spec.ts">tests/coupon.spec.ts</a> had the same fixed wait. It now waits for <code>$37.80</code>.</li>
            <li><a data-open="src/cart/CartTotal.tsx">src/cart/CartTotal.tsx</a> is unchanged. The component was fine; only the tests guessed.</li>
          </ul>
          <h4>Checks</h4>
          <p><code>pnpm test checkout --repeat 20</code> passed <strong>40 of 40</strong> runs. <code>pnpm lint</code> and <code>pnpm typecheck</code> are clean.</p>
          <h4>Pull request</h4>
          <p>The full suite passes. I opened a PR: <strong>Wait for the cart total in checkout tests</strong>.</p>`,
        usage: usage(182.4, 2.1, 9),
      },
      {
        id: 'flaky-2',
        title: 'Review the fix',
        agent: 'Codex',
        ask: 'Review the change to the checkout tests. Anything we missed?',
        answer: `
          <p>The change is right: both specs now wait on what the user sees instead of a timer.</p>
          <h4>One more spot</h4>
          <p><a data-open="tests/orders.spec.ts">tests/orders.spec.ts</a> still has <code>waitForTimeout(300)</code> before reading the order list. It hasn't failed yet, but it's the same pattern.</p>
          <p>Want me to switch it to <code>expect(list).toHaveCount(3)</code>?</p>`,
        usage: usage(64.8, 0.9, 4),
      },
    ],
  },
  {
    id: 'paginate',
    title: 'Paginate the orders API',
    env: 'checkout-app',
    sandbox: 'Modal',
    when: '34m',
    chats: [
      {
        id: 'paginate-1',
        title: 'Paginate the orders API',
        agent: 'Codex',
        ask: 'Add cursor pagination to GET /orders. 50 a page, newest first.',
        answer: `
          <p>Reading <a data-open="src/api/orders.ts">src/api/orders.ts</a>: it returns every order in one query, about 12,000 rows for the biggest shop.</p>
          <h4>Plan</h4>
          <ul>
            <li>Take <code>?cursor=</code> and <code>?limit=</code> (default 50, at most 200).</li>
            <li>Order by <code>created_at desc, id desc</code> so ties stay stable.</li>
            <li>Return <code>nextCursor</code>, or <code>null</code> on the last page.</li>
          </ul>`,
        usage: usage(41.2, 1.4, 3),
      },
    ],
  },
  {
    id: 'ratelimit',
    title: 'Rate limit the login route',
    env: 'checkout-app',
    sandbox: 'Daytona',
    when: '1h',
    chats: [
      {
        id: 'ratelimit-1',
        title: 'Rate limit the login route',
        agent: 'Gemini',
        ask: 'Limit POST /login to 5 tries a minute per IP and per email.',
        answer: `
          <p>There's already a Redis client in <code>src/lib/redis.ts</code>, so I'm using a sliding window there rather than adding a package.</p>
          <p>Over the limit, the route answers <code>429</code> with a <code>Retry-After</code> header.</p>`,
        usage: usage(28.9, 1.1, 2),
      },
    ],
  },
  {
    id: 'darkmode',
    title: 'Dark mode for settings',
    env: 'storefront',
    sandbox: 'Vercel',
    when: '2h',
    chats: [
      {
        id: 'darkmode-1',
        title: 'Dark mode for settings',
        agent: 'OpenCode',
        ask: 'The settings page ignores dark mode. Fix it.',
        answer: `
          <p>Done. The settings page used hard-coded <code>#fff</code> backgrounds in three places; they now use the theme's <code>--surface</code>.</p>
          <p>I checked it in both modes in the browser. Ready for a look.</p>`,
        usage: usage(19.3, 0.6, 2),
      },
    ],
  },
  {
    id: 'nplus1',
    title: 'Fix N+1 query in orders',
    env: 'checkout-app',
    sandbox: 'Daytona',
    when: '5h',
    chats: [
      {
        id: 'nplus1-1',
        title: 'Fix N+1 query in orders',
        agent: 'Claude Code',
        ask: 'The orders page makes a query per order for its items. Batch it.',
        answer: `
          <p>The page now loads every order's items in one query with <code>where order_id in (…)</code>.</p>
          <p>For a page of 50 orders that's <strong>2 queries instead of 51</strong>; the page went from 840ms to 95ms locally.</p>`,
        usage: usage(52.7, 1.2, 4),
      },
    ],
  },
  {
    id: 'vite',
    title: 'Upgrade to Vite 7',
    env: 'storefront',
    sandbox: 'Modal',
    when: '1d',
    chats: [
      {
        id: 'vite-1',
        title: 'Upgrade to Vite 7',
        agent: 'Codex',
        ask: 'Upgrade the app to Vite 7 and fix whatever breaks.',
        answer: `
          <p>Upgraded. Two things needed changes: the old <code>splitVendorChunkPlugin</code> is gone (removed it), and <code>build.target</code> now defaults to baseline browsers.</p>
          <p>Build, tests and the dev server all pass.</p>`,
        usage: usage(77.1, 2.4, 6),
      },
    ],
  },
  {
    id: 'webhooks',
    title: 'Retry failed webhooks',
    env: 'checkout-app',
    sandbox: 'Daytona',
    when: '2d',
    chats: [
      {
        id: 'webhooks-1',
        title: 'Retry failed webhooks',
        agent: 'Claude Code',
        ask: 'Retry failed webhook deliveries with backoff.',
        answer: `
          <p>Failed deliveries now retry 5 times: after 1, 5, 30 minutes, then 2 and 12 hours. After that they're marked failed and shown in the dashboard.</p>`,
        usage: usage(38.5, 1.0, 3),
      },
    ],
  },
  {
    id: 'emails',
    title: 'Translate signup emails',
    repo: 'acme/emails',
    sandbox: 'Vercel',
    when: '3d',
    chats: [
      {
        id: 'emails-1',
        title: 'Translate signup emails',
        agent: 'Gemini',
        ask: 'Translate the three signup emails into Spanish, French and German.',
        answer: `
          <p>Added <code>es</code>, <code>fr</code> and <code>de</code> versions of all three emails. They're picked from the user's locale, with English as the fallback.</p>`,
        usage: usage(22.6, 3.8, 2),
      },
    ],
  },
  {
    id: 'images',
    title: 'Cache product images',
    env: 'storefront',
    sandbox: 'Modal',
    when: '4d',
    chats: [
      {
        id: 'images-1',
        title: 'Cache product images',
        agent: 'OpenCode',
        ask: 'Product images are slow. Cache them.',
        answer: `
          <p>Images now go through the CDN with a one-year cache and a content hash in the URL, so a changed image gets a new URL.</p>`,
        usage: usage(15.2, 0.5, 1),
      },
    ],
  },
]

// ── Files ──────────────────────────────────────────────────────────────────

export interface TreeNode {
  name: string
  path: string
  children?: TreeNode[]
  /** Changed by the agent (M in the explorer, listed in Changes). */
  changed?: { added: number; removed: number }
}

export const tree: TreeNode = {
  name: 'checkout-app',
  path: '',
  children: [
    {
      name: '.github',
      path: '.github',
      children: [{ name: 'workflows', path: '.github/workflows', children: [{ name: 'ci.yml', path: '.github/workflows/ci.yml' }] }],
    },
    {
      name: 'src',
      path: 'src',
      children: [
        {
          name: 'api',
          path: 'src/api',
          children: [
            { name: 'orders.ts', path: 'src/api/orders.ts' },
            { name: 'pricing.ts', path: 'src/api/pricing.ts' },
          ],
        },
        { name: 'cart', path: 'src/cart', children: [{ name: 'CartTotal.tsx', path: 'src/cart/CartTotal.tsx' }] },
      ],
    },
    {
      name: 'tests',
      path: 'tests',
      children: [
        { name: 'checkout.spec.ts', path: 'tests/checkout.spec.ts', changed: { added: 6, removed: 2 } },
        { name: 'coupon.spec.ts', path: 'tests/coupon.spec.ts', changed: { added: 3, removed: 1 } },
        { name: 'orders.spec.ts', path: 'tests/orders.spec.ts' },
      ],
    },
    { name: 'package.json', path: 'package.json' },
    { name: 'playwright.config.ts', path: 'playwright.config.ts' },
  ],
}

/** Folders open at first. */
export const openFolders = ['', 'src', 'tests']

/** Each file's text. Lines starting with "+ " are ones the agent added (shown in green). */
export const files: Record<string, string> = {
  'tests/checkout.spec.ts': `import { test, expect } from '@playwright/test'

test('pays for the cart', async ({ page }) => {
  await page.goto('/checkout')
  await page.getByRole('button', { name: 'Add to cart' }).click()

+ // Wait for the total the pricing API sends back, not a fixed delay.
+ const total = page.getByTestId('cart-total')
+ await expect(total).toHaveText('$42.00')

  await page.getByRole('button', { name: 'Pay' }).click()
+ await expect(page.getByText('Payment received')).toBeVisible()
+ await expect(page).toHaveURL(/\\/orders\\/\\d+/)
+ // The order page shows the same total.
  await expect(page.getByTestId('order-total')).toHaveText('$42.00')
})`,
  'tests/coupon.spec.ts': `import { test, expect } from '@playwright/test'

test('applies a coupon', async ({ page }) => {
  await page.goto('/checkout')
  await page.getByLabel('Coupon').fill('SAVE10')
  await page.getByRole('button', { name: 'Apply' }).click()

+ // 10% off $42.00, once pricing has answered.
+ await expect(page.getByTestId('cart-total')).toHaveText('$37.80')
+ await expect(page.getByText('SAVE10 applied')).toBeVisible()
})`,
  'tests/orders.spec.ts': `import { test, expect } from '@playwright/test'

test('lists recent orders', async ({ page }) => {
  await page.goto('/orders')
  await page.waitForTimeout(300)
  const list = page.getByRole('listitem')
  expect(await list.count()).toBe(3)
})`,
  'src/api/orders.ts': `import { db } from '../lib/db'

export async function listOrders(shopId: string) {
  // Every order, in one query.
  return db.order.findMany({
    where: { shopId },
    orderBy: { createdAt: 'desc' },
    include: { items: true },
  })
}`,
  'src/api/pricing.ts': `export async function priceCart(items: CartItem[]) {
  const response = await fetch('/api/pricing', {
    method: 'POST',
    body: JSON.stringify({ items }),
  })
  // Takes 200–900ms, depending on the shop's tax rules.
  return (await response.json()) as { total: number }
}`,
  'src/cart/CartTotal.tsx': `import { usePrice } from './usePrice'

export function CartTotal({ items }: { items: CartItem[] }) {
  const { total, loading } = usePrice(items)
  if (loading) return <span className="skeleton" />
  return <strong data-testid="cart-total">\${total.toFixed(2)}</strong>
}`,
  '.github/workflows/ci.yml': `name: CI
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - run: pnpm install --frozen-lockfile
      - run: pnpm exec playwright install --with-deps
      - run: pnpm test`,
  'package.json': `{
  "name": "checkout-app",
  "private": true,
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "test": "playwright test",
    "lint": "eslint .",
    "typecheck": "tsc --noEmit"
  }
}`,
  'playwright.config.ts': `import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  retries: 0,
  use: { baseURL: 'http://localhost:5173' },
  webServer: { command: 'pnpm dev', port: 5173 },
})`,
}

export interface CodeLine {
  html: string
  added: boolean
}

export const codeLines = (path: string): CodeLine[] =>
  (files[path] ?? '').split('\n').map((line) => {
    const added = line.startsWith('+ ')
    const text = added ? `  ${line.slice(2)}` : line
    return { html: colour(text) || ' ', added }
  })

/** Plain lines, for the search panel. */
export const searchIndex = Object.entries(files).flatMap(([path, text]) =>
  text.split('\n').map((line, index) => ({ path, line: index + 1, text: line.replace(/^\+ /, '  ').trim() })),
)

/** What the terminal prints when it first opens. */
export const terminalScript = [
  { text: '$ pnpm test', delay: 0, kind: 'cmd' },
  { text: '', delay: 300 },
  { text: 'Running 14 tests using 4 workers', delay: 500 },
  { text: '', delay: 100 },
  { text: '  ✓  checkout.spec.ts › pays for the cart (2.1s)', delay: 700, kind: 'ok' },
  { text: '  ✓  coupon.spec.ts › applies a coupon (1.8s)', delay: 400, kind: 'ok' },
  { text: '  ✓  orders.spec.ts › lists recent orders (1.2s)', delay: 400, kind: 'ok' },
  { text: '  ✓  cart.spec.ts › removes an item (0.9s)', delay: 300, kind: 'ok' },
  { text: '  ✓  auth.spec.ts › signs in (1.4s)', delay: 300, kind: 'ok' },
  { text: '  …', delay: 400 },
  { text: '', delay: 200 },
  { text: '  14 passed (9.8s)', delay: 600, kind: 'ok' },
] as const
