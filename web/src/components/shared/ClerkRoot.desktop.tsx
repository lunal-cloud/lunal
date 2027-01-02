import { ClerkProvider } from '@clerk/electron/react'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'

/*
 * Clerk for the desktop app: its session is kept by Electron, and Google, Apple
 * and GitHub open in the user's own browser. The app has its own sign-in forms,
 * so Clerk's ready-made ones, a script from its CDN, stay out: this stands in for them.
 */
window.__internal_ClerkUICtor ??= class {
  static version = 'none'
  /** Clerk asks for its forms while starting, to close any that are open. There are none, so it's never answered. */
  ensureMounted = () => new Promise<never>(() => {})
} as unknown as NonNullable<Window['__internal_ClerkUICtor']>

export default ClerkProvider
