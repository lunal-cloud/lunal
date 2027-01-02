import { env } from '../config/env.js'

/**
 * WEB_ORIGINS entries are exact origins (`https://app.example.com`) or, for hosts
 * whose subdomain changes per instance (a sandbox's preview URL), a wildcard over
 * exactly one leading label: `https://*.preview.example.com`. Same scheme and
 * port are still required, and the wildcard never matches the bare domain or
 * several labels (`a.b.preview...`), so it can't be widened by accident.
 */
const wildcard = (entry: string) => {
  const m = /^(https?):\/\/\*\.([^/*]+)$/.exec(entry)
  return m ? new RegExp(`^${m[1]}://[a-z0-9]([a-z0-9-]*[a-z0-9])?\\.${m[2]!.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') : null
}

const exact = env.WEB_ORIGINS.filter((o) => !o.includes('*'))
const patterns = env.WEB_ORIGINS.map(wildcard).filter((r): r is RegExp => !!r)

/**
 * The desktop app's own origin (desktop/src/addresses.ts), the same on every server.
 * No website can have it: browsers don't serve pages from a scheme like this one.
 */
export const DESKTOP_ORIGIN = 'lunal-desktop://app'

export const isAllowedOrigin = (origin: string | undefined | null): boolean =>
  !!origin && (origin === DESKTOP_ORIGIN || exact.includes(origin) || patterns.some((r) => r.test(origin)))

/**
 * The `azp` values to accept for a request from `origin`: that origin when it's
 * allowed (Clerk compares exactly, so a pattern match is passed through as the
 * one origin), otherwise only the exact entries.
 */
export const authorizedPartiesFor = (origin: string | undefined | null): string[] => (origin && isAllowedOrigin(origin) ? [origin] : exact)

/**
 * The parties to hand Clerk for a request. The mobile app is native: it sends no
 * Origin, and Clerk mints its tokens without `azp`, which Clerk's own check
 * refuses. So with no Origin Clerk checks nothing (`[]`) and `requireAuth`
 * checks the claim with `isAzpAllowedFrom` instead. The desktop app is native
 * too, though its pages do send an Origin.
 */
export const clerkPartiesFor = (origin: string | undefined | null): string[] =>
  origin && origin !== DESKTOP_ORIGIN ? authorizedPartiesFor(origin) : []

/** No Origin: a native app's token (no `azp`), or one minted for an exact origin, as before. */
export const isAzpAllowedWithoutOrigin = (azp: unknown): boolean =>
  azp === undefined || azp === null || (typeof azp === 'string' && exact.includes(azp))

/** The `azp` check for requests Clerk makes none for (`clerkPartiesFor`). True for the rest: Clerk has checked them. */
export const isAzpAllowedFrom = (azp: unknown, origin: string | undefined): boolean => {
  if (!origin) return isAzpAllowedWithoutOrigin(azp)
  return origin !== DESKTOP_ORIGIN || azp === undefined || azp === null || azp === DESKTOP_ORIGIN
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(?=:|$)/

/**
 * A WebSocket that may be the mobile app's, rather than a page's on another
 * site. iOS and Android put the address they dial in Origin (or leave it out),
 * where a browser puts the page's own. So Origin has to be this server itself:
 * the Host it was asked at, or, behind a proxy, the one the proxy was asked at
 * (a page can set neither). Its token still says who it's for: see `isNativeAzp`.
 */
export const isNativeSocket = (origin: string | undefined, ...hosts: (string | string[] | undefined)[]): boolean => {
  if (origin === undefined || origin === DESKTOP_ORIGIN) return true
  if (!URL.canParse(origin)) return false
  const { protocol, host: from } = new URL(origin)
  if (protocol !== 'https:' && protocol !== 'http:') return false
  // A tunnel may name the same loopback port differently in the two.
  const same = (host: string) => host.toLowerCase().replace(LOOPBACK, 'localhost')
  return hosts.some((host) => typeof host === 'string' && host !== '' && same(host) === same(from))
}

/** The `azp` of a token on such a socket: a native app's (none), or a page's of ours where web and core share an address. */
export const isNativeAzp = (azp: unknown, origin: string | undefined): boolean =>
  isAzpAllowedWithoutOrigin(azp) || (isAllowedOrigin(origin) && azp === origin)
