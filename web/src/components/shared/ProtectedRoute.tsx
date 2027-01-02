import { isFromStudents } from '@/components/billing/StudentDialog'
import AppLoader from '@/components/shared/AppLoader'
import Button from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/Card'
import { useGetMe } from '@/hooks/useMe'
import { isBuying } from '@/lib/buyLink'
import { isOnboardingDismissed } from '@/hooks/useOnboarding'
import { toast } from '@/lib/toast'
import { rememberAuthReturnTo } from '@/lib/authReturn'
import { confirmSignIn } from '@/lib/lastSignIn'
import { useAuth, useClerk } from '@clerk/react'
import { useEffect } from 'react'
import { IconOffline } from '@/icons'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'

export default function ProtectedRoute({
  children,
  skipOnboarding = false,
}: {
  children: React.ReactNode
  /** Shown even before onboarding is done: GitHub's callback, which onboarding sends you through. */
  skipOnboarding?: boolean
}) {
  const { data: user, isLoading, isError, refetch } = useGetMe()
  const { isLoaded, isSignedIn } = useAuth()
  const clerk = useClerk()
  const navigate = useNavigate()
  const location = useLocation()

  // Right after sign-in the live Clerk client already has an active session,
  // but the React auth state (isSignedIn) can lag a render or two behind.
  // Treat that window as still loading - redirecting on it is what bounced
  // freshly signed-in users back to the auth page.
  const isSessionSettling = isLoaded && !isSignedIn && clerk.session?.status === 'active'

  // The backend definitively rejected a signed-in Clerk session (blocked or
  // unverified account). End the session so /auth doesn't bounce straight
  // back here.
  const isRejected = isLoaded && !!isSignedIn && !isLoading && !isError && !user

  // In: the method just used to sign in is the one to tag "Last used" next time.
  useEffect(() => {
    if (user) confirmSignIn()
  }, [user])

  useEffect(() => {
    if (isLoading || isSessionSettling || isError) return

    if (isRejected) {
      toast.error("Your account can't access this app.")
      void clerk.signOut(() => navigate('/auth', { replace: true }))
      return
    }

    if (user) return
    // Letting a terminal in: back to its code once they're signed in.
    if (location.pathname === '/cli') rememberAuthReturnTo(window.location.href)
    navigate('/auth', { replace: true })
  }, [user, isLoading, isSessionSettling, isError, isRejected, clerk, navigate, location.pathname])

  if (isLoading || isSessionSettling) {
    return <AppLoader message="Signing you in…" />
  }

  // Backend unreachable or erroring: keep the session and let the user retry.
  if (isError) {
    return (
      <EmptyState
        className="min-h-screen justify-center"
        icon={<IconOffline />}
        title="Couldn't reach the server"
        description="Check your connection, then try again."
      >
        <Button variant="primary" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </EmptyState>
    )
  }

  if (!user) {
    return null
  }

  // New accounts are sent to onboarding (a page in the app) until they finish it or close it.
  // Pages onboarding sends you to (the environment form) are let through, and come back to it.
  const fromOnboarding = new URLSearchParams(location.search).get('from') === 'onboarding'
  // Someone who came for the student year gets it first; onboarding comes with the next page.
  const forStudents = isFromStudents(location.state) || (location.pathname === '/settings/plan' && location.hash === '#student')
  if (
    !user.onboardedAt &&
    !skipOnboarding &&
    !fromOnboarding &&
    !forStudents &&
    // Nor someone who came from the website to buy the plan.
    !isBuying(location) &&
    location.pathname !== '/onboarding' &&
    !isOnboardingDismissed(user.id)
  ) {
    return <Navigate to="/onboarding" replace />
  }

  return <>{children}</>
}
