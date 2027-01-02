/*
 * Which addresses belong to the app, and what happens to the ones that don't.
 * No Electron here, so the tests can cover it.
 */

/** Its own scheme, not the mobile app's `lunal:`, which an iPhone app on a Mac would also claim. */
export const SCHEME = 'lunal-desktop'
export const HOST = 'app'
/** The app's origin. Core allows it by name (core/src/lib/origins.ts). */
export const APP_ORIGIN = `${SCHEME}://${HOST}`

const parse = (address: string) => (URL.canParse(address) ? new URL(address) : null)

/** `new URL(…).origin` is "null" in Node for a scheme of our own, so it's put together here. */
export const originOf = (address: string): string | null => {
  const url = parse(address)
  return url && `${url.protocol}//${url.host}`
}

/**
 * The address to open in the user's browser, or null to open nothing: a page
 * shown here mustn't be able to start other apps or open files.
 *
 * GitHub sends people back to the web app, wherever they started. A trip that
 * starts here is marked in its `state`, and the web app passes the answer on
 * (web's components/auth/ReturnToApp). Core signs what's before the mark.
 */
export const externalAddress = (address: string): string | null => {
  const url = parse(address)
  if (!url) return null
  if (url.protocol === 'mailto:') return url.href
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const state = url.searchParams.get('state')
  if (url.hostname === 'github.com' && state && /^[\w-]+\.[\w-]+$/.test(state)) url.searchParams.set('state', `${state}.desktop`)
  return url.href
}

/** Where links from outside may lead. Any site can open one, so only pages that are safe to land on. */
const LINKABLE = [/^\/github\/callback$/, /^\/tasks\/[\w-]+$/]

/** The page a `lunal-desktop://app/…` link opens, or null if it isn't one we follow. */
export const linkedPage = (link: string): string | null => {
  const url = parse(link)
  if (!url || originOf(link) !== APP_ORIGIN) return null
  return LINKABLE.some((page) => page.test(url.pathname)) ? url.pathname + url.search : null
}

/**
 * The bundled file for a path: itself if it names one, else the app's page,
 * whose router takes it from there. Null when it points outside the bundle.
 */
export const bundledFile = (address: string): string | null => {
  let path: string
  try {
    path = decodeURIComponent(new URL(address).pathname)
  } catch {
    return null
  }
  if (path.includes('\0') || path.includes('\\') || path.split('/').includes('..')) return null
  return /\.\w+$/.test(path) ? path.slice(1) : 'index.html'
}

/**
 * A preview's cookie, as it has to be to work here. On the web, previews and the app
 * share a site (lunal.cloud); here they don't, and a browser holds back cookies from
 * another site's frame unless they ask. Without this nobody could sign in to their
 * own app in a preview.
 */
export const frameCookie = (cookie: string) =>
  `${cookie
    .split(';')
    .filter((part, at) => at === 0 || !/^\s*(samesite\b|secure\s*$)/i.test(part))
    .join(';')}; SameSite=None; Secure`
