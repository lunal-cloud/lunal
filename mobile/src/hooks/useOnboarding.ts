import { isEmptyProject, useEnvironments } from '@/hooks/useEnvironments'
import { useGithubStatus, type GithubStatus } from '@/hooks/useGithub'
import type { MeUser } from '@/hooks/useMe'
import { useCredentials } from '@/hooks/useProviders'
import { storage } from '@/lib/storage'

export type OnboardingStep = 'heard' | 'github' | 'agent' | 'sandbox' | 'environment' | 'star'
export const ONBOARDING_STEPS: OnboardingStep[] = ['heard', 'github', 'agent', 'sandbox', 'environment', 'star']

/** GitHub is connected and Lunal is installed on at least one account. */
export const githubReady = (github: GithubStatus | undefined) =>
  !!github?.configured && github.connected && !github.needsReconnect && github.installations.length > 0

/**
 * Which onboarding steps are done. The star step is only ever done by finishing.
 * `missing`: what a task can't start without, of those known not to be done: one whose answer couldn't be loaded isn't in it.
 */
export function useOnboardingSteps(me: MeUser | null | undefined) {
  const credentials = useCredentials()
  const github = useGithubStatus()
  const environments = useEnvironments()
  // The first answers only: trying again after a failure isn't loading, or a screen that
  // waits for this and asks again when it opens would go back and forth for good.
  const loading = [credentials, github, environments].some((query) => query.isLoading && !query.errorUpdateCount)
  const has = (kind: 'AGENT' | 'SANDBOX') => !!credentials.data?.some((c) => c.kind === kind && c.status === 'VALID')
  // Starting without GitHub: an empty project is there, and GitHub isn't connected. No repos to pick from, so no environment step.
  const nothingToConnect = github.data?.configured === false
  const withoutGithub = !!github.data && !githubReady(github.data) && !nothingToConnect && !!environments.data?.some(isEmptyProject)
  const steps = withoutGithub || nothingToConnect ? ONBOARDING_STEPS.filter((id) => id !== 'environment') : ONBOARDING_STEPS
  const done: Record<OnboardingStep, boolean> = {
    heard: !!me?.heardFrom,
    // A server without the GitHub App has nothing to connect.
    github: githubReady(github.data) || nothingToConnect || withoutGithub,
    agent: has('AGENT'),
    sandbox: has('SANDBOX'),
    environment: (environments.data?.length ?? 0) > 0,
    star: false,
  }
  const known: Partial<Record<OnboardingStep, boolean>> = {
    github: !!github.data,
    agent: !!credentials.data,
    sandbox: !!credentials.data,
  }
  // Without any environment New task starts in an empty project, which needs no GitHub either.
  if (environments.data?.length === 0) known.github = false
  return {
    loading,
    steps,
    done,
    withoutGithub,
    missing: steps.filter((id) => known[id] && !done[id]),
    next: steps.find((id) => !done[id]) ?? 'star',
  }
}

const dismissedKey = (userId: string) => `lunal.onboarding-dismissed.${userId}`
/** Closed once: the app stops opening onboarding by itself for this account, on this phone. */
export const isOnboardingDismissed = (userId: string) => storage.get(dismissedKey(userId)) === '1'
export const dismissOnboarding = (userId: string) => storage.set(dismissedKey(userId), '1')
