import { useSSO } from '@clerk/expo'
import { useSignInWithApple } from '@clerk/expo/apple'
import * as AuthSession from 'expo-auth-session'
import { useState } from 'react'
import { NATIVE_IOS } from '@/lib/appleAccount'
import { getClerkError } from '@/lib/clerkErrors'

export type OAuthProvider = 'oauth_apple' | 'oauth_google' | 'oauth_github'

/**
 * Apple, Google and GitHub through Clerk in the system browser (a popup on web), back to
 * the app's `sso-callback` route. Native redirect URLs (lunal://sso-callback) must
 * be allowed in the Clerk dashboard under Native applications. On iOS, Apple is
 * the system's sheet instead: the app's bundle ID must be registered there too.
 */
export function useOAuth() {
  const { startSSOFlow } = useSSO()
  const { startAppleAuthenticationFlow } = useSignInWithApple()
  const [pending, setPending] = useState<OAuthProvider | null>(null)

  const signInWith = async (strategy: OAuthProvider): Promise<string | null> => {
    setPending(strategy)
    try {
      const { createdSessionId, setActive } =
        // Not in Expo Go: its token would be for Expo Go's bundle ID, which Clerk refuses.
        strategy === 'oauth_apple' && NATIVE_IOS
          ? await startAppleAuthenticationFlow()
          : await startSSOFlow({ strategy, redirectUrl: AuthSession.makeRedirectUri({ path: 'sso-callback' }) })
      if (createdSessionId && setActive) await setActive({ session: createdSessionId })
      // No session and no error: they closed it. Nothing to say.
      return null
    } catch (error) {
      return getClerkError(error).message || (error instanceof Error ? error.message : 'Sign-in failed.')
    } finally {
      setPending(null)
    }
  }

  return { signInWith, pending }
}
