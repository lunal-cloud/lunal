import { useAuth as useClerkAuth, useClerk } from '@clerk/react'
// The v6 signal-based useSignIn/useSignUp have a different API; these are the
// classic custom-flow hooks, still supported in v6.
import { useSignIn, useSignUp } from '@clerk/react/legacy'
import { useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { useNavigate } from 'react-router-dom'

import { GET_ME_QUERY_KEY, type MeUser } from '@/hooks/useMe'
import api from '@/lib/api'
import { takeAuthReturnTo } from '@/lib/authReturn'
import { leaveSignedOut, setSigningOut } from '@/lib/signOut'

type EmailAuthResult =
  | { ok: true; status: 'signed_in' }
  | { ok: true; status: 'verify_email'; message: string }
  | { ok: true; status: 'verify_code'; message: string }
  | { ok: false; message: string }

type ClerkErrorInfo = {
  code?: string
  message?: string
}

const getEmailVerificationRedirectUrl = () => `${window.location.origin}/?verified=email`

const getClerkError = (error: unknown): ClerkErrorInfo => {
  if (!error || typeof error !== 'object' || !('errors' in error)) {
    return {}
  }

  const errors = (
    error as {
      errors?: Array<{ code?: string; message?: string; longMessage?: string }>
    }
  ).errors

  return {
    code: errors?.[0]?.code,
    message: errors?.[0]?.longMessage || errors?.[0]?.message,
  }
}

const isIdentifierNotFound = (code?: string) => code === 'form_identifier_not_found' || code === 'form_password_or_identifier_incorrect'

const isExistingIdentifier = (code?: string) => code === 'form_identifier_exists' || code === 'form_identifier_exists__email_address'

const isSessionExists = (code?: string) => code === 'session_exists'

// Second factors we can finish with a plain 6-digit code. Clerk's "client trust"
// (a sign-in from an unrecognised device) uses email_code.
type SecondFactorStrategy = 'email_code' | 'phone_code' | 'totp'
const SECOND_FACTOR_ORDER: SecondFactorStrategy[] = ['email_code', 'phone_code', 'totp']
const SECOND_FACTOR_MESSAGE: Record<SecondFactorStrategy, string> = {
  email_code: 'We sent a 6-digit code to your email. Enter it below to finish signing in.',
  phone_code: 'We sent a 6-digit code by text message. Enter it below to finish signing in.',
  totp: 'Enter the 6-digit code from your authenticator app to finish signing in.',
}

export function useAuth() {
  const { signIn, isLoaded, setActive } = useSignIn()
  const { signUp, isLoaded: isSignUpLoaded } = useSignUp()
  const clerk = useClerk()
  const { signOut } = clerk
  const { isSignedIn } = useClerkAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // The second factor (if any) the in-flight sign-in is waiting on.
  const secondFactorRef = useRef<SecondFactorStrategy | null>(null)

  const goToDashboard = () => {
    // Sent here from the website's pricing: back to it, not the dashboard.
    const back = takeAuthReturnTo()
    if (back) {
      window.location.replace(back)
      return
    }
    navigate('/dashboard', { replace: true })
  }

  /** Answers with what went wrong, if the provider's page couldn't be opened. */
  const loginWithOAuth = async (strategy: 'oauth_apple' | 'oauth_google' | 'oauth_github'): Promise<string | null> => {
    if (!isLoaded || !signIn) return 'Auth not ready yet.'

    if (isSignedIn) {
      goToDashboard()
      return null
    }

    try {
      await signIn.authenticateWithRedirect({
        strategy,
        redirectUrl: `${window.location.origin}/sso-callback`,
        // /auth sends a signed-in visitor on: to the website if they came from
        // its pricing, otherwise to the dashboard.
        redirectUrlComplete: `${window.location.origin}/auth`,
      })
      return null
    } catch (error: unknown) {
      return getClerkError(error).message || "Sign-in didn't finish. Please try again."
    }
  }

  const loginWithApple = () => loginWithOAuth('oauth_apple')
  const loginWithGoogle = () => loginWithOAuth('oauth_google')
  const loginWithGithub = () => loginWithOAuth('oauth_github')

  // setActive()'s promise can resolve before Clerk's client-side session
  // state (clerk.session/clerk.user) has actually finished propagating - in
  // production this uses a custom Clerk domain that syncs cookies across an
  // extra round trip, unlike the shared dev domain. Navigating too early
  // races ProtectedRoute, which reads a still-stale "signed out" state and
  // bounces straight back to "/". Poll the live Clerk client (not a React
  // snapshot) until the session is actually active before routing.
  const waitForActiveSession = async (timeoutMs = 4000, intervalMs = 50): Promise<boolean> => {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      if (clerk.session?.status === 'active' && clerk.user) return true
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
    return false
  }

  const activateSession = async (sessionId: string | null) => {
    if (!sessionId || !setActive) return false

    await setActive({ session: sessionId })
    await waitForActiveSession()

    // Load the profile with the new session's token before routing. The shared
    // token getter still holds the signed-out snapshot at this point, so a
    // refetch from ProtectedRoute would 401, cache null and bounce to "/".
    try {
      const token = await clerk.session?.getToken()
      await queryClient.fetchQuery({
        queryKey: [...GET_ME_QUERY_KEY, true],
        queryFn: async () => {
          const { data } = await api.get('/auth/me', {
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          })
          return (data.data as MeUser) || null
        },
      })
    } catch {
      // ProtectedRoute retries the profile fetch on its own.
    }

    // Honour the website's redirect_url (goToDashboard falls back to the dashboard).
    goToDashboard()
    return true
  }

  // Password accepted but Clerk wants one more step (new-device "client trust"
  // or a second factor): pick a code-based factor, send it, and hand back to the
  // caller to collect the code (see verifySignInCode).
  const beginSecondFactor = async (attempt: NonNullable<typeof signIn>): Promise<EmailAuthResult> => {
    const supported = attempt.supportedSecondFactors ?? []
    const strategy = SECOND_FACTOR_ORDER.find((candidate) => supported.some((factor) => factor.strategy === candidate))

    if (!strategy) {
      return {
        ok: false,
        message: "This sign-in needs a verification method Lunal doesn't support yet. Try Apple, Google or GitHub.",
      }
    }

    secondFactorRef.current = strategy
    // An authenticator app has nothing to send.
    if (strategy !== 'totp') await attempt.prepareSecondFactor({ strategy })

    return {
      ok: true,
      status: 'verify_code',
      message: SECOND_FACTOR_MESSAGE[strategy],
    }
  }

  const needsSecondFactor = (status: string | null | undefined) => status === 'needs_client_trust' || status === 'needs_second_factor'

  // Email the user a 6-digit verification code to finish signup. The code is
  // confirmed later via verifyEmailCode().
  const sendSignupVerificationCode = async () => {
    if (!signUp) return
    await signUp.prepareEmailAddressVerification({ strategy: 'email_code' })
  }

  const startEmailSignup = async (email: string, password: string): Promise<EmailAuthResult> => {
    if (!signUp) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    if (isSignedIn) {
      goToDashboard()
      return { ok: true, status: 'signed_in' }
    }

    try {
      const signUpAttempt = await signUp.create({
        emailAddress: email,
        password,
      })

      if (signUpAttempt.status === 'complete') {
        await activateSession(signUpAttempt.createdSessionId)
        return { ok: true, status: 'signed_in' }
      }

      if (signUpAttempt.unverifiedFields.includes('email_address')) {
        await sendSignupVerificationCode()
        return {
          ok: true,
          status: 'verify_code',
          message: 'We sent a 6-digit code to your email. Enter it below to finish signing up.',
        }
      }

      return {
        ok: false,
        message: 'Signup needs more information before it can continue.',
      }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)

      if (isSessionExists(clerkError.code)) {
        goToDashboard()
        return { ok: true, status: 'signed_in' }
      }

      if (
        isExistingIdentifier(clerkError.code) &&
        signUp.emailAddress?.toLowerCase() === email.toLowerCase() &&
        signUp.unverifiedFields.includes('email_address')
      ) {
        await sendSignupVerificationCode()
        return {
          ok: true,
          status: 'verify_code',
          message: 'That email is already awaiting verification. We sent a new code to your email.',
        }
      }

      return {
        ok: false,
        message: clerkError.message || 'Unable to create an account.',
      }
    }
  }

  // Strict sign-in: never auto-creates an account. If the email isn't
  // registered (or the password is wrong) it returns an error to surface in a
  // toast - used by the sign-in tab where signup must stay a separate action.
  const signInWithEmail = async (email: string, password: string): Promise<EmailAuthResult> => {
    if (!isLoaded || !signIn || !setActive) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    if (isSignedIn) {
      goToDashboard()
      return { ok: true, status: 'signed_in' }
    }

    try {
      const signInAttempt = await signIn.create({
        strategy: 'password',
        identifier: email,
        password,
      })

      if (signInAttempt.status === 'complete') {
        await activateSession(signInAttempt.createdSessionId)
        return { ok: true, status: 'signed_in' }
      }

      if (needsSecondFactor(signInAttempt.status)) {
        return await beginSecondFactor(signIn)
      }

      return {
        ok: false,
        message: 'Additional verification is required for this sign-in.',
      }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)

      if (isSessionExists(clerkError.code)) {
        goToDashboard()
        return { ok: true, status: 'signed_in' }
      }

      if (isIdentifierNotFound(clerkError.code)) {
        return {
          ok: false,
          message: 'No account found with that email and password.',
        }
      }

      return {
        ok: false,
        message: clerkError.message || 'Email sign-in failed.',
      }
    }
  }

  const loginWithEmailPassword = async (email: string, password: string): Promise<EmailAuthResult> => {
    if (!isLoaded || !isSignUpLoaded || !signIn || !signUp || !setActive) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    if (isSignedIn) {
      goToDashboard()
      return { ok: true, status: 'signed_in' }
    }

    try {
      const signInAttempt = await signIn.create({
        strategy: 'password',
        identifier: email,
        password,
      })

      if (signInAttempt.status === 'complete') {
        await activateSession(signInAttempt.createdSessionId)
        return { ok: true, status: 'signed_in' }
      }

      if (signInAttempt.status === 'needs_first_factor') {
        const emailFactor = signInAttempt.supportedFirstFactors?.find((factor) => factor.strategy === 'email_link')

        if (emailFactor && 'emailAddressId' in emailFactor) {
          const { startEmailLinkFlow } = signInAttempt.createEmailLinkFlow()

          void startEmailLinkFlow({
            emailAddressId: emailFactor.emailAddressId,
            redirectUrl: getEmailVerificationRedirectUrl(),
          })
            .then(async (attempt) => {
              if (attempt.status === 'complete') {
                await activateSession(attempt.createdSessionId)
              }
            })
            .catch((err) => {
              console.warn('[auth] sign-in email link flow failed', err)
            })

          return {
            ok: true,
            status: 'verify_email',
            message: 'We sent you a verification link. Open it from your email to finish logging in.',
          }
        }

        return {
          ok: true,
          status: 'verify_email',
          message: 'Please verify your email before logging in.',
        }
      }

      if (needsSecondFactor(signInAttempt.status)) {
        return await beginSecondFactor(signIn)
      }

      return {
        ok: false,
        message: 'Additional verification is required for this sign-in.',
      }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)

      if (isSessionExists(clerkError.code)) {
        goToDashboard()
        return { ok: true, status: 'signed_in' }
      }

      if (isIdentifierNotFound(clerkError.code)) {
        return startEmailSignup(email, password)
      }

      return {
        ok: false,
        message: clerkError.message || 'Email sign-in failed.',
      }
    }
  }

  const resendEmailVerification = async (email: string, password: string): Promise<EmailAuthResult> => {
    if (!isSignUpLoaded || !signUp) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    if (signUp.emailAddress?.toLowerCase() === email.toLowerCase() && signUp.unverifiedFields.includes('email_address')) {
      await sendSignupVerificationCode()
      return {
        ok: true,
        status: 'verify_code',
        message: 'We sent a new code to your email.',
      }
    }

    return startEmailSignup(email, password)
  }

  // Confirm the 6-digit code the user received and, on success, sign them in.
  const verifyEmailCode = async (code: string): Promise<EmailAuthResult> => {
    if (!isSignUpLoaded || !signUp) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    try {
      const attempt = await signUp.attemptEmailAddressVerification({ code })

      if (attempt.status === 'complete') {
        await activateSession(attempt.createdSessionId)
        return { ok: true, status: 'signed_in' }
      }

      return { ok: false, message: "That code didn't work. Please try again." }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)
      return {
        ok: false,
        message: clerkError.message || 'Invalid or expired verification code.',
      }
    }
  }

  // Finish a sign-in that was waiting on a second factor / client-trust code.
  const verifySignInCode = async (code: string): Promise<EmailAuthResult> => {
    const strategy = secondFactorRef.current
    if (!isLoaded || !signIn || !strategy) {
      return { ok: false, message: 'Sign-in expired. Please start again.' }
    }

    try {
      const attempt = await signIn.attemptSecondFactor({ strategy, code })

      if (attempt.status === 'complete') {
        await activateSession(attempt.createdSessionId)
        return { ok: true, status: 'signed_in' }
      }

      return { ok: false, message: "That code didn't work. Please try again." }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)
      return {
        ok: false,
        message: clerkError.message || 'Invalid or expired verification code.',
      }
    }
  }

  const resendSignInCode = async (): Promise<EmailAuthResult> => {
    const strategy = secondFactorRef.current
    if (!isLoaded || !signIn || !strategy) {
      return { ok: false, message: 'Sign-in expired. Please start again.' }
    }

    try {
      if (strategy !== 'totp') await signIn.prepareSecondFactor({ strategy })
      return {
        ok: true,
        status: 'verify_code',
        message: SECOND_FACTOR_MESSAGE[strategy],
      }
    } catch (error: unknown) {
      return {
        ok: false,
        message: getClerkError(error).message || 'Unable to resend the code.',
      }
    }
  }

  // Forgot-password flow: email a 6-digit code, then confirm it together with
  // the new password. Mirrors the signup verify-code flow above.
  const sendPasswordResetCode = async (email: string): Promise<EmailAuthResult> => {
    if (!isLoaded || !signIn) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    try {
      await signIn.create({
        strategy: 'reset_password_email_code',
        identifier: email,
      })
      return {
        ok: true,
        status: 'verify_code',
        message: 'We sent a 6-digit code to your email.',
      }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)

      if (isIdentifierNotFound(clerkError.code)) {
        return {
          ok: false,
          message: 'No account found with that email.',
        }
      }

      return {
        ok: false,
        message: clerkError.message || 'Unable to send a reset code.',
      }
    }
  }

  const resetPassword = async (code: string, password: string): Promise<EmailAuthResult> => {
    if (!isLoaded || !signIn || !setActive) {
      return { ok: false, message: 'Auth not ready yet.' }
    }

    try {
      const attempt = await signIn.attemptFirstFactor({
        strategy: 'reset_password_email_code',
        code,
        password,
      })

      if (attempt.status === 'complete') {
        await activateSession(attempt.createdSessionId)
        return { ok: true, status: 'signed_in' }
      }

      return { ok: false, message: "That code didn't work. Please try again." }
    } catch (error: unknown) {
      const clerkError = getClerkError(error)
      return {
        ok: false,
        message: clerkError.message || 'Invalid or expired code.',
      }
    }
  }

  /** Signs out, then leaves for Lunal's website. */
  const logout = async () => {
    // Leave the protected route first so ProtectedRoute never re-runs its
    // auth check (and flashes the "Authenticating..." loader) while signOut
    // clears the session. /auth shows the loader meanwhile.
    setSigningOut(true)
    navigate('/auth', { replace: true })
    queryClient.removeQueries({ queryKey: ['get-me'] })
    try {
      // The callback takes the place of Clerk's own redirect to afterSignOutUrl.
      await signOut(leaveSignedOut)
    } catch (error) {
      // Still signed in: /auth takes them back to the app.
      setSigningOut(false)
      navigate('/auth', { replace: true })
      throw error
    }
  }

  return {
    /** Clerk has loaded, so a sign-in can start. */
    isReady: Boolean(isLoaded && signIn),
    loginWithOAuth,
    loginWithApple,
    loginWithGoogle,
    loginWithGithub,
    signInWithEmail,
    startEmailSignup,
    loginWithEmailPassword,
    resendEmailVerification,
    verifyEmailCode,
    verifySignInCode,
    resendSignInCode,
    sendPasswordResetCode,
    resetPassword,
    logout,
  }
}
