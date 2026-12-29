import type { Environment } from '@/hooks/useEnvironments'
import type { GithubStatus } from '@/hooks/useGithub'
import type { Credential, CredentialKind } from '@/hooks/useProviders'

export type OnboardingStep = 'heard' | 'github' | 'agent' | 'sandbox' | 'environment' | 'star'
const STEPS: OnboardingStep[] = ['heard', 'github', 'agent', 'sandbox', 'environment', 'star']

export interface OnboardingProgress {
  /** The steps there are: without GitHub there are no repos to pick from, so no environment step. */
  steps: OnboardingStep[]
  /** The star step is only ever done by finishing. */
  done: Record<OnboardingStep, boolean>
  /** Chose to start without GitHub: an empty project is there, and GitHub isn't connected. */
  withoutGithub: boolean
}

/** Signed in to GitHub, with Lunal's app on at least one account. */
export const githubConnected = (github: GithubStatus | undefined) =>
  !!github?.configured && github.connected && !github.needsReconnect && github.installations.length > 0

/** How far along an account is, from what it has. */
export function onboardingProgress({
  heardFrom,
  credentials,
  github,
  environments,
}: {
  heardFrom?: string | null
  credentials: Pick<Credential, 'kind' | 'status'>[]
  github: GithubStatus | undefined
  environments: Pick<Environment, 'repos'>[]
}): OnboardingProgress {
  const valid = (kind: CredentialKind) => credentials.some((c) => c.kind === kind && c.status === 'VALID')
  const connected = githubConnected(github)
  // A server without the GitHub App has nothing to connect.
  const nothingToConnect = github?.configured === false
  const withoutGithub = !connected && !nothingToConnect && environments.some((e) => e.repos.length === 0)
  return {
    steps: withoutGithub || nothingToConnect ? STEPS.filter((id) => id !== 'environment') : STEPS,
    done: {
      heard: !!heardFrom,
      github: connected || nothingToConnect || withoutGithub,
      agent: valid('AGENT'),
      sandbox: valid('SANDBOX'),
      environment: environments.length > 0,
      star: false,
    },
    withoutGithub,
  }
}
