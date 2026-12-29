import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IconType } from 'react-icons'
import { FaReddit, FaYoutube } from 'react-icons/fa'
import { FaXTwitter } from 'react-icons/fa6'
import { FcGoogle } from 'react-icons/fc'
import { LuBot, LuEllipsis, LuUsers } from 'react-icons/lu'
import { SiYcombinator } from 'react-icons/si'
import { useLocation } from 'react-router-dom'
import Community from '@/components/onboarding/Community'
import GithubConnect from '@/components/onboarding/GithubConnect'
import StartFrom from '@/components/onboarding/StartFrom'
import ConnectorSelect from '@/components/onboarding/ConnectorSelect'
import { Loading } from '@/components/ui/Spinner'
import { cx } from '@/components/ui/cx'
import { IconCheck, IconClose } from '@/icons'
import { useEmptyProject } from '@/hooks/useEnvironments'
import Button, { IconButton } from '@/components/ui/Button'
import { useGithubStatus } from '@/hooks/useGithub'
import { useSaveOnboarding, type MeUser } from '@/hooks/useMe'
import { useAgentCatalog, useCredentials, useProviderCatalog } from '@/hooks/useProviders'
import { useOnboardingSteps } from '@/hooks/useOnboarding'
import { githubConnected, type OnboardingStep as StepId } from '@/lib/onboarding'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

/** The GitHub step's, once there's nothing left to pick. */
const GITHUB_CONNECTED = { title: 'GitHub is connected', subtitle: 'Agents can clone these repos and open pull requests.' }
/** The same on a server without the GitHub App. */
const GITHUB_OFF = { title: 'Connect GitHub', subtitle: 'Agents clone your repos and open pull requests.' }

const EASE = [0.22, 1, 0.36, 1] as const

const SOURCES = ['X (Twitter)', 'YouTube', 'Reddit', 'Hacker News', 'Google search', 'An AI assistant', 'A friend or colleague'] as const
const OTHER = 'Other'

/** Each choice's mark, in its brand's color where it has one. */
const SOURCE_ICONS: Record<string, { Icon: IconType; className?: string }> = {
  'X (Twitter)': { Icon: FaXTwitter },
  YouTube: { Icon: FaYoutube, className: 'text-[#ff0033]' },
  Reddit: { Icon: FaReddit, className: 'text-[#ff4500]' },
  'Hacker News': { Icon: SiYcombinator, className: 'text-[#ff6600]' },
  'Google search': { Icon: FcGoogle },
  'An AI assistant': { Icon: LuBot, className: 'text-fg-muted' },
  'A friend or colleague': { Icon: LuUsers, className: 'text-fg-muted' },
  [OTHER]: { Icon: LuEllipsis, className: 'text-fg-muted' },
}

const COPY: Record<StepId, { title: string; subtitle: string }> = {
  heard: { title: 'Where did you hear about Lunal?', subtitle: 'It helps us know what’s working.' },
  github: { title: 'What will your agents work on?', subtitle: 'Your own repos, or something new. You can switch any time.' },
  agent: { title: 'Add a coding agent', subtitle: 'Your own subscription or API key: Claude Code, Codex and more.' },
  sandbox: { title: 'Choose a sandbox provider', subtitle: 'The machines your agents run in. They bill to your own account.' },
  environment: { title: 'Where should tasks start?', subtitle: 'From a repo or an empty project. There’s nothing else to set up.' },
  star: { title: 'Join the community', subtitle: 'Come say hi and hear what’s new. All optional.' },
}

/**
 * New accounts go through this before anything else, as a page in the app:
 * where they heard of us, GitHub, a coding agent, a sandbox provider, then
 * what tasks start from. GitHub can wait: without it, tasks start in an empty
 * project and there's no such step. It reopens where it was left (GitHub
 * sends you away and back) until it's finished.
 */
export default function OnboardingScreen({
  me,
  onFinished,
  onClose,
}: {
  me: MeUser
  /** After the last step. */
  onFinished: () => void
  /** The × or a click outside the card. */
  onClose: () => void
}) {
  const location = useLocation()
  const credentials = useCredentials()
  const github = useGithubStatus()
  const agents = useAgentCatalog()
  const providers = useProviderCatalog()
  const save = useSaveOnboarding()

  const steps = useOnboardingSteps(me)
  const STEPS = steps.steps
  const emptyProject = useEmptyProject()
  const loading = steps.loading || agents.isLoading || providers.isLoading
  const done = steps.done

  // Opens on the first step not done yet, or the one it was opened for; from then on, Back and Continue move it.
  const [step, setStep] = useState<StepId | null>(() => (location.state as { step?: StepId } | null)?.step ?? null)
  const current = loading ? null : step && STEPS.includes(step) ? step : steps.next
  const index = current ? STEPS.indexOf(current) : 0

  // Where you heard of us: one of the choices (anything else saved before counts as Other).
  const saved = me.heardFrom ?? ''
  const savedIsChoice = (SOURCES as readonly string[]).includes(saved)
  const [choice, setChoice] = useState<string>(saved ? (savedIsChoice ? saved : OTHER) : '')
  const heardFrom = choice

  const go = (to: StepId) => setStep(to)

  const next = async () => {
    if (!current) return
    try {
      if (current === 'heard') {
        if (heardFrom !== me.heardFrom) await save.mutateAsync({ heardFrom })
      } else if (current === 'star') {
        await save.mutateAsync({ complete: true })
        onFinished()
        return
      } else if (current === 'environment' && !done.environment) {
        // Nothing picked: tasks start in an empty project.
        return await startEmpty('star')
      }
      go(STEPS[index + 1]!)
    } catch (error) {
      toast.error("Couldn't save that", { description: apiErrorMessage(error) })
    }
  }

  /** In an empty project: the environment its tasks start in is made here, then on to the next step. */
  const startEmpty = async (then: StepId) => {
    try {
      await emptyProject.open()
      go(then)
    } catch (error) {
      toast.error("Couldn't set up an empty project", { description: apiErrorMessage(error) })
    }
  }

  const canContinue = current === 'heard' ? !!heardFrom : current ? done[current] || current === 'environment' || current === 'star' : false
  const copy =
    current === 'github' && github.data?.configured === false
      ? GITHUB_OFF
      : current === 'github' && githubConnected(github.data)
        ? GITHUB_CONNECTED
        : current && COPY[current]

  // A press outside the card closes it. A native listener on the backdrop itself, so presses in
  // dialogs and menus the steps open (portaled to the body) never count as outside.
  const titleId = useId()
  const reduceMotion = useReducedMotion()
  const backdropRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const backdrop = backdropRef.current
    if (!backdrop) return
    const onPointerDown = (event: PointerEvent) => {
      if (!cardRef.current?.contains(event.target as Node)) closeRef.current()
    }
    // Escape closes it too, unless a dialog a step opened is on top (that one closes first).
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelectorAll('[aria-modal="true"]').length > 1) return
      closeRef.current()
    }
    cardRef.current?.focus()
    backdrop.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      backdrop.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // Like the app's dialogs: over the whole page on the light scrim, centered, under any dialog a step opens.
  return createPortal(
    <motion.div
      ref={backdropRef}
      className="fixed inset-0 z-40 overflow-y-auto bg-[var(--scrim)]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
    >
      <div className="flex min-h-full items-center justify-center p-4">
        <motion.div
          ref={cardRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          // Like the task box: the white card in a dark tray, everything on the card.
          className="relative w-full max-w-[560px] rounded-[16px] bg-tray p-1 shadow-popover outline-none"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.26, ease: EASE }}
        >
          <div className="relative flex flex-col rounded-2xl bg-surface shadow-card">
            {/* Close, alone at the card's top right. */}
            <IconButton label="Close" size="sm" onClick={onClose} className="absolute top-3 right-3 z-10">
              <IconClose />
            </IconButton>
            {/* One height for every step, so the card never changes size; a longer step scrolls inside it. */}
            <div className="h-[min(300px,calc(100dvh-200px))] max-sm:h-[min(400px,calc(100dvh-140px))] overflow-y-auto">
              {!current || !copy ? (
                <Loading className="h-full" />
              ) : (
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={current}
                    // Blur-in swap between steps.
                    initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, filter: 'blur(3px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(3px)' }}
                    transition={{ duration: 0.2, ease: EASE }}
                    className="px-5 pt-5 pb-5"
                  >
                    <h2 id={titleId} className="pr-8 text-base leading-[22px] font-semibold tracking-[-0.01em]">
                      {copy.title}
                    </h2>
                    <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{copy.subtitle}</p>

                    <div className="mt-4">
                      {current === 'heard' && <HeardFrom choice={choice} onChoice={setChoice} />}
                      {current === 'github' && (
                        <GithubConnect
                          status={github.data}
                          returnTo={location.pathname + location.search}
                          without={{
                            chosen: steps.withoutGithub,
                            pending: emptyProject.pending,
                            onChoose: () => void startEmpty('agent'),
                          }}
                        />
                      )}
                      {current === 'agent' && (
                        <ConnectorSelect kind="AGENT" catalog={agents.data ?? []} credentials={credentials.data ?? []} />
                      )}
                      {current === 'sandbox' && (
                        <ConnectorSelect kind="SANDBOX" catalog={providers.data ?? []} credentials={credentials.data ?? []} />
                      )}
                      {current === 'environment' && (
                        <StartFrom
                          empty={{
                            exists: !!emptyProject.existing,
                            pending: emptyProject.pending,
                            onChoose: () => void startEmpty('star'),
                          }}
                          onPicked={() => go('star')}
                        />
                      )}
                      {current === 'star' && <Community />}
                    </div>
                  </motion.div>
                </AnimatePresence>
              )}
            </div>

            <footer className="relative flex shrink-0 items-center justify-between gap-2 px-5 pb-5">
              {/* Kept on the first step too, hidden, so nothing moves when it appears. */}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => go(STEPS[index - 1]!)}
                className={cx(index === 0 && 'invisible')}
                aria-hidden={index === 0 || undefined}
                tabIndex={index === 0 ? -1 : undefined}
              >
                Back
              </Button>
              {/* Which step this is: a dot each, the current one wider. Centered on the card; on a phone, between
                the buttons, where the wider last button would cover it. */}
              <span
                className="flex items-center gap-1.5 sm:absolute sm:left-1/2 sm:-translate-x-1/2"
                aria-label={`Step ${index + 1} of ${STEPS.length}`}
              >
                {STEPS.map((id, i) => (
                  <motion.span
                    key={id}
                    className={cx('h-1.5 rounded-full', i === index ? 'bg-foreground' : i < index ? 'bg-fg-subtle' : 'bg-wash-strong')}
                    initial={false}
                    animate={{ width: i === index ? 16 : 6 }}
                    transition={{ duration: 0.26, ease: EASE }}
                  />
                ))}
              </span>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void next()}
                disabled={!canContinue || save.isPending || emptyProject.pending}
              >
                {current === 'star' ? 'Start using Lunal' : 'Continue'}
              </Button>
            </footer>
          </div>
        </motion.div>
      </div>
    </motion.div>,
    document.body,
  )
}

function HeardFrom({ choice, onChoice }: { choice: string; onChoice: (value: string) => void }) {
  return (
    <div>
      <div role="radiogroup" aria-label="Where did you hear about Lunal?" className="grid gap-2 sm:grid-cols-2">
        {[...SOURCES, OTHER].map((source) => {
          const active = source === choice
          const { Icon, className } = SOURCE_ICONS[source]!
          return (
            <button
              key={source}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChoice(source)}
              className={cx(
                'flex h-10 items-center gap-2.5 rounded-[9px] px-3.5 text-left text-[13.5px] transition-[box-shadow,background-color] duration-150',
                // The chosen one's ring is its focus mark too: no second ring around it.
                active ? 'bg-wash-strong shadow-hairline' : 'bg-surface shadow-hairline hover:bg-surface-hover',
              )}
            >
              <Icon className={cx('size-4 shrink-0', className)} aria-hidden />
              <span className="flex-1">{source}</span>
              {active && <IconCheck className="size-4" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}
