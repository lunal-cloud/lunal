import { Navigate } from 'react-router-dom'
import AppLoader from '@/components/shared/AppLoader'
import { useGetMe } from '@/hooks/useMe'
import { isOnboardingDismissed, useOnboardingSteps } from '@/hooks/useOnboarding'

/** Landing route after sign-in: onboarding until everything's connected, then a new task. */
export default function DashboardPage() {
  const { data: me } = useGetMe()
  const { loading, done } = useOnboardingSteps(me)

  if (loading) return <AppLoader />
  const ready = done.sandbox && done.github && done.agent
  // Closed onboarding: the new task page, and the sidebar's card to carry on.
  const dismissed = !!me && !me.onboardedAt && isOnboardingDismissed(me.id)
  return <Navigate to={ready || dismissed ? '/tasks/new' : '/onboarding'} replace />
}
