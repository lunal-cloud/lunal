import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/ui/Button'
import CopyButton from '@/components/ui/CopyButton'
import Segmented from '@/components/ui/Segmented'
import Spinner from '@/components/ui/Spinner'
import { cx } from '@/components/ui/cx'
import { usePairing, usePairingStatus } from '@/hooks/useMachines'
import { credentialsQuery, type Credential } from '@/hooks/useProviders'
import { apiErrorMessage } from '@/lib/apiError'
import { timeLeft } from '@/lib/machines'
import { toast } from '@/lib/toast'

/** How long a paired machine gets to connect, asked once a second. */
const CONNECT_TRIES = 15

/**
 * Connects a machine the user owns: a command to run on it, and a wait until
 * it has. With a credential, pairs that machine again (a lost login, a
 * reinstall or a new computer) under the same entry.
 */
export default function PairMachine({ credential, onDone }: { credential?: Credential | null; onDone?: (credential: Credential) => void }) {
  const queryClient = useQueryClient()
  const [service, setService] = useState(false)
  const pairing = usePairing(credential?.id)
  const status = usePairingStatus(pairing.data?.id)
  const pairedId = status.data?.status === 'paired' ? status.data.credentialId : null

  const done = useRef(onDone)
  useEffect(() => void (done.current = onDone))
  useEffect(() => {
    if (!pairedId) return
    // Its sizes too: it may be another computer now.
    void queryClient.invalidateQueries({ queryKey: credentialsQuery.queryKey })
    // Paired comes first, then it connects: a moment later, or a few seconds as a service.
    let gone = false
    void (async () => {
      let paired: Credential | undefined
      for (let tries = 0; tries < CONNECT_TRIES && !gone && !paired?.machine?.online; tries++) {
        if (tries) await new Promise((resolve) => setTimeout(resolve, 1000))
        const credentials = await queryClient.fetchQuery({ ...credentialsQuery, staleTime: 0 }).catch(() => null)
        paired = credentials?.find(({ id }) => id === pairedId) ?? paired
      }
      if (gone || !paired) return
      if (paired.machine?.online) toast.success(`${paired.label} is connected`)
      else toast.info(`${paired.label} is paired, but not connected yet`, { description: 'See what the command says on the machine.' })
      done.current?.(paired)
    })()
    return () => void (gone = true)
  }, [pairedId, queryClient])

  const now = useNow(!!pairing.data && !pairedId)
  const expired = !pairedId && !!pairing.data && (status.data?.status === 'expired' || new Date(pairing.data.expiresAt).getTime() <= now)
  const command = pairing.data ? `${pairing.data.command}${service ? ' --service' : ''}` : ''
  const problem = pairing.error ?? status.error

  return (
    <div className="flex flex-col gap-4">
      {credential && (
        <div className="flex flex-col gap-2 text-[13px] leading-5 text-fg-muted">
          <p>
            <span className="font-medium text-foreground">The same machine:</span> its tasks carry on where they were.
          </p>
          <p>
            <span className="font-medium text-foreground">A new or wiped one:</span> each task gets a new sandbox with your next message.
            Work that wasn’t pushed or saved by Lunal is lost.
          </p>
        </div>
      )}

      <div className="flex flex-col gap-[7px]">
        <p className="px-0.5 text-[13px] leading-5 font-medium">Run this on the machine</p>
        <div className="rounded-2xl bg-tray p-1">
          <div className="flex h-8 items-center gap-2 pr-0.5 pl-1">
            <Segmented
              label="Where it runs"
              size="sm"
              className="bg-transparent! shadow-none!"
              value={service ? 'service' : 'terminal'}
              onChange={(value) => setService(value === 'service')}
              options={[
                { value: 'terminal', label: 'In the terminal' },
                { value: 'service', label: 'In the background' },
              ]}
            />
            <span className="flex-1" />
            {command && !expired && <CopyButton text={command} label="Copy command" />}
          </div>
          <pre
            className={cx(
              'mt-1 min-h-11 rounded-xl bg-surface px-3 py-2.5 font-mono text-[12.5px] leading-6 break-words whitespace-pre-wrap shadow-card',
              expired && 'text-fg-faint line-through select-none',
            )}
          >
            {command}
          </pre>
        </div>
        <p className="px-0.5 text-[12.5px] leading-[18px] text-fg-subtle">
          {service
            ? 'Starts with the machine and keeps running after you sign out. Needs systemd.'
            : 'Keep the terminal open: tasks can only start while it runs.'}{' '}
          The machine needs Node.js 20 or newer, Docker and 4 GB of memory.
        </p>
      </div>

      {expired || problem ? (
        <div className="flex items-center gap-3">
          <p role="alert" className={cx('flex-1 text-[13px] leading-5', expired ? 'text-fg-muted' : 'text-danger')}>
            {expired ? 'This code has expired.' : apiErrorMessage(problem, 'Couldn’t reach Lunal.')}
          </p>
          <Button size="sm" loading={pairing.isPending} onClick={pairing.renew}>
            New code
          </Button>
        </div>
      ) : (
        <div className="flex h-8 items-center gap-2 text-[13px] text-fg-muted" role="status">
          <Spinner className="size-3.5" />
          <span className="flex-1">{pairedId ? 'Paired. Connecting…' : 'Waiting for the machine…'}</span>
          {pairing.data && !pairedId && (
            <span className="text-[12.5px] text-fg-subtle tabular-nums" aria-hidden>
              Expires in {timeLeft(pairing.data.expiresAt, now)}
            </span>
          )}
        </div>
      )}

      <p className="text-[12.5px] leading-[18px] text-fg-subtle">
        Each task gets its own container, but agents can reach your network. Only connect a machine you’re happy to run them on.
      </p>
    </div>
  )
}

/** The time, each second while `ticking`. */
const useNow = (ticking: boolean) => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}
