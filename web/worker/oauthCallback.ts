/**
 * Where Apple, Google and GitHub send people back. Clerk ties a sign-in to the browser it
 * started in (a cookie). From an app's built-in browser (X, Instagram) the way back can open
 * in another one, which has no such cookie, and Clerk answers with a page of JSON.
 *
 * Instead they go to /auth, which starts the same sign-in again in the browser they're now
 * in. The session is never handed from one browser to the other: a link could then sign
 * someone in to an account that isn't theirs.
 */
export const CALLBACK_PATH = '/__clerk/v1/oauth_callback'

type Provider = 'apple' | 'google' | 'github'

/** Apple answers with a POST, which Clerk turns into a GET that no longer says it's Apple's. */
const FROM_APPLE = 'lunal_from_apple'

const providerOf = (params: URLSearchParams): Provider | null => {
  if (params.has(FROM_APPLE)) return 'apple'
  // Declined, or failed at the provider: not something to start again unasked.
  if (!params.has('code') || params.has('error')) return null
  // Google always names itself or the scopes it granted; GitHub sends no scopes.
  if (params.get('iss') === 'https://accounts.google.com' || params.has('scope')) return 'google'
  return 'github'
}

/** Which provider this came from, and the request without our own mark on it. */
export function prepareCallback(request: Request): { request: Request; provider: Provider | null } {
  const url = new URL(request.url)
  const provider = providerOf(url.searchParams)
  if (!url.searchParams.has(FROM_APPLE)) return { request, provider }
  url.searchParams.delete(FROM_APPLE)
  return { request: new Request(url, request), provider }
}

async function isAuthorizationInvalid(response: Response): Promise<boolean> {
  if (response.status !== 403) return false
  try {
    const body = await response.clone().json()
    return Array.isArray(body?.errors) && body.errors.some((error) => error?.code === 'authorization_invalid')
  } catch {
    return false
  }
}

export async function finishCallback(request: Request, response: Response, provider: Provider | null): Promise<Response> {
  const url = new URL(request.url)
  const location = response.headers.get('location')
  const next = location ? new URL(location, url) : null
  const isCallback = next?.origin === url.origin && next.pathname === CALLBACK_PATH

  const refused = isCallback ? next.searchParams.get('err_code') : url.searchParams.get('err_code')
  if (refused === 'authorization_invalid' || (await isAuthorizationInvalid(response))) {
    const auth = new URL('/auth', url)
    auth.searchParams.set('interrupted', provider ?? 'unknown')
    return new Response(null, { status: 303, headers: { Location: auth.href, 'Cache-Control': 'no-store' } })
  }

  if (isCallback && request.method === 'POST' && next.searchParams.has('code')) {
    next.searchParams.set(FROM_APPLE, '1')
    const headers = new Headers(response.headers)
    headers.set('Location', next.href)
    return new Response(response.body, { status: response.status, headers })
  }
  return response
}
