import type { CaptureResult } from 'posthog-js'

/*
 * Visits to Lunal's own app (app.lunal.cloud), counted with PostHog and with our
 * own Umami (stats.rinkitadhana.com, shared with our other sites). Only which
 * page was opened: this app shows people's code, chats and keys, so nothing on
 * the page is read (no clicks, text, recordings or errors), nobody is
 * identified, and no cookie or local storage is used. PostHog tells visitors
 * apart by a hash it changes every day.
 *
 * Addresses are cleaned before they leave the browser (cleanEvent): no ids, no
 * ?query (sign-in codes come back in it) and no #hash.
 *
 * The website has its own copy of the setup (landing/src/scripts/analytics.ts).
 * A self-hosted app never sends anything: only app.lunal.cloud does.
 */
const HOST = 'app.lunal.cloud'
const KEY = import.meta.env.VITE_POSTHOG_KEY
// Sent to directly, without Umami's script: no outside code runs in the app.
const UMAMI = 'https://stats.rinkitadhana.com/api/u'
const UMAMI_SITE = 'a919b8d2-379e-4b26-99b5-a965bda4fc47'

/** "/tasks/cmya0k2z" → "/tasks/:id". Which task or environment it was stays here. */
export const cleanPath = (path: string) => path.replace(/(\/(?:tasks|environments)\/)(?!new(?:\/|$))[^/?#]+/g, '$1:id')

/** Left out: a page's title, and the ids ad networks put on a click (gclid, fbclid…), which can point to one person. */
const LEFT_OUT = /(^\$?title|clk?id|cid|braid|gclsrc|gad_source|li_fat_id|igshid|epik|oppref|_kx)$/

const cleanValue = (key: string, value: unknown) => {
  if (typeof value !== 'string') return value
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      return url.origin + cleanPath(url.pathname)
    } catch {
      return null
    }
  }
  return key.includes('pathname') ? cleanPath(value.split(/[?#]/)[0]!) : value
}

/** Drops an event that isn't a visit, and cleans every address in one that is. */
export const cleanEvent = (event: CaptureResult | null): CaptureResult | null => {
  if (!event || (event.event !== '$pageview' && event.event !== '$pageleave')) return null
  const clean = (values: Record<string, unknown> | undefined) =>
    values &&
    Object.fromEntries(
      Object.entries(values)
        .filter(([key]) => !LEFT_OUT.test(key))
        .map(([key, value]) => [key, cleanValue(key, value)]),
    )
  return { ...event, properties: clean(event.properties)!, $set: clean(event.$set), $set_once: clean(event.$set_once) }
}

/** What Umami is told about a visit: the page without ids, campaign tags (utm_source…), and the site it came from. */
export const cleanVisit = (href: string, referrer: string) => {
  const { pathname, searchParams } = new URL(href)
  const tags = new URLSearchParams([...searchParams].filter(([key]) => key.startsWith('utm_'))).toString()
  return { url: cleanPath(pathname) + (tags && `?${tags}`), referrer: referrer && cleanValue('referrer', referrer) }
}

let cameFrom: string | undefined

const countInUmami = async () => {
  if (window.location.hostname !== HOST) return
  // The site they came from goes with the first page only.
  const visit = cleanVisit(window.location.href, cameFrom ?? document.referrer)
  cameFrom = ''
  const { width, height } = window.screen
  await fetch(UMAMI, {
    method: 'POST',
    keepalive: true,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'event',
      payload: { website: UMAMI_SITE, hostname: HOST, language: navigator.language, screen: `${width}x${height}`, ...visit },
    }),
  })
}

const start = async () => {
  if (!KEY || window.location.hostname !== HOST) return null
  const { default: posthog } = await import('posthog-js/dist/module.slim')
  posthog.init(KEY, {
    api_host: 'https://us.i.posthog.com',
    cookieless_mode: 'always',
    person_profiles: 'never',
    before_send: cleanEvent,
    // Pages are counted by countPage, as the app moves between them.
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
  return posthog
}

let started: ReturnType<typeof start> | undefined

/** Counts a visit to the page that's open. Never throws: a blocker may stop it, and the app goes on. */
export const countPage = () => {
  started ??= start()
  started.then((posthog) => posthog?.capture('$pageview')).catch(() => {})
  countInUmami().catch(() => {})
}
