/*
 * Visits to lunal.cloud, counted with PostHog: which page, and where the
 * visitor came from. No cookies or local storage, nobody is identified, and
 * clicks and text aren't read. PostHog tells visitors apart by a hash it
 * changes every day. The app has its own copy (web/src/lib/analytics.ts).
 *
 * Loaded once the page is idle, so it never slows the page down.
 */
import { posthogKey } from '../data/site'

/** Without ?query or #hash. Campaign tags (utm_source…) are sent on their own. */
const bare = (value: unknown) => (typeof value === 'string' && /^https?:\/\//i.test(value) ? value.split(/[?#]/)[0] : value)

/** The ids ad networks put on a click (gclid, fbclid…): they can point to one person, so they're left out. */
const AD_CLICK = /(clk?id|cid|braid|gclsrc|gad_source|li_fat_id|igshid|epik|oppref|_kx)$/

const start = async () => {
  const { default: posthog } = await import('posthog-js/dist/module.slim')
  posthog.init(posthogKey, {
    api_host: 'https://us.i.posthog.com',
    cookieless_mode: 'always',
    person_profiles: 'never',
    before_send: (event) =>
      event && {
        ...event,
        properties: Object.fromEntries(
          Object.entries(event.properties)
            .filter(([key]) => !AD_CLICK.test(key))
            .map(([key, value]) => [key, bare(value)]),
        ),
      },
    capture_pageview: false,
    capture_pageleave: true,
    autocapture: false,
    rageclick: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_performance: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
  })
  posthog.capture('$pageview')
}

if (/^(www\.)?lunal\.cloud$/.test(location.hostname)) {
  const run = () => void start().catch(() => {}) // A blocker may stop it.
  const whenIdle = () => ('requestIdleCallback' in window ? requestIdleCallback(run, { timeout: 3000 }) : setTimeout(run, 1000))
  if (document.readyState === 'complete') whenIdle()
  else addEventListener('load', whenIdle, { once: true })
}
