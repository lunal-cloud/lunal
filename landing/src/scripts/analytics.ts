/*
 * Visits to lunal.cloud, counted with PostHog and with our own Umami
 * (stats.rinkitadhana.com, shared with our other sites): which page, and where
 * the visitor came from. No cookies or local storage, nobody is identified, and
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

/** One visit, sent to Umami directly: its script isn't loaded. Of the ?query, only campaign tags go. */
const countInUmami = () => {
  const tags = new URLSearchParams([...new URLSearchParams(location.search)].filter(([key]) => key.startsWith('utm_'))).toString()
  return fetch('https://stats.rinkitadhana.com/api/u', {
    method: 'POST',
    keepalive: true,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'event',
      payload: {
        website: 'a7362ca9-4a42-4a3f-abce-494178fec009',
        hostname: 'lunal.cloud',
        url: location.pathname + (tags && `?${tags}`),
        referrer: bare(document.referrer),
        title: document.title,
        language: navigator.language,
        screen: `${screen.width}x${screen.height}`,
      },
    }),
  })
}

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
  const run = () => void Promise.allSettled([start(), countInUmami()]) // A blocker may stop them.
  const whenIdle = () => ('requestIdleCallback' in window ? requestIdleCallback(run, { timeout: 3000 }) : setTimeout(run, 1000))
  if (document.readyState === 'complete') whenIdle()
  else addEventListener('load', whenIdle, { once: true })
}
