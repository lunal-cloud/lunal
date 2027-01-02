// The landing page sends signed-out visitors to /auth?redirect_url=<its pricing
// section>, and expects them back there once they're signed in. Sign-in can
// leave this page (Google, GitHub), so the address is kept in sessionStorage.
// The app's own /students link does the same, and /cli, where a terminal is let in.
const KEY = 'auth-return-to'

// Only Lunal's own website, or /students and /cli here, never another address someone put in a link.
const isReturnUrl = (url: string) => {
  try {
    const { origin, pathname } = new URL(url)
    if (origin === window.location.origin) return pathname === '/students' || pathname === '/cli'
    return origin === 'https://lunal.cloud' || (import.meta.env.DEV && origin === 'http://localhost:4321')
  } catch {
    return false
  }
}

export function rememberAuthReturnTo(url: string | null) {
  if (!url || !isReturnUrl(url)) return
  try {
    sessionStorage.setItem(KEY, url)
  } catch {
    // Storage blocked: sign-in lands on the dashboard as usual.
  }
}

/** The kept address, if there is one, without clearing it. */
export function peekAuthReturnTo(): string | null {
  try {
    const url = sessionStorage.getItem(KEY)
    return url && isReturnUrl(url) ? url : null
  } catch {
    return null
  }
}

/** The kept address, cleared so it only brings someone back once. */
export function takeAuthReturnTo(): string | null {
  const url = peekAuthReturnTo()
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // ignore
  }
  return url
}
