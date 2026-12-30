import { useGithubStatus } from '@/hooks/useGithub'
import type { MeUser } from '@/hooks/useMe'
import { useCredentials } from '@/hooks/useProviders'
import { useEnvironments } from '@/hooks/useEnvironments'
import { onboardingProgress, type OnboardingStep } from '@/lib/onboarding'

export const ONBOARDING_STEP_LABELS: Record<OnboardingStep, string> = {
  heard: 'Where you heard of Lunal',
  github: 'Connect GitHub',
  agent: 'Add a coding agent',
  sandbox: 'Choose a sandbox provider',
  environment: 'Pick where tasks start',
  star: 'Join the community',
}

/** The onboarding steps, which are done, and the one to do next. */
export function useOnboardingSteps(me: MeUser | null | undefined) {
  const credentials = useCredentials()
  const github = useGithubStatus()
  const environments = useEnvironments()
  const { steps, done, withoutGithub } = onboardingProgress({
    heardFrom: me?.heardFrom,
    credentials: credentials.data ?? [],
    github: github.data,
    environments: environments.data ?? [],
  })
  return {
    loading: credentials.isLoading || github.isLoading || environments.isLoading,
    steps,
    done,
    withoutGithub,
    next: steps.find((id) => !done[id]) ?? 'star',
    count: steps.filter((id) => done[id]).length,
  }
}

// Closed (× or a click outside): the app stops sending this account to onboarding, in this browser.
const dismissedKey = (userId: string) => `onboarding-dismissed:${userId}`

export const isOnboardingDismissed = (userId: string) => {
  try {
    return localStorage.getItem(dismissedKey(userId)) === '1'
  } catch {
    return false
  }
}

export const dismissOnboarding = (userId: string) => {
  try {
    localStorage.setItem(dismissedKey(userId), '1')
  } catch {
    // Storage blocked: it opens again next time.
  }
}
