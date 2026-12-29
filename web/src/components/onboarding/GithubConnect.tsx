import { useState } from 'react'
import { FaGithub } from 'react-icons/fa'
import { Notice } from '@/components/ui/Card'
import Choice from '@/components/onboarding/Choice'
import { IconButton } from '@/components/ui/Button'
import Menu, { MenuItem } from '@/components/ui/Menu'
import { buttonClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import LunalLogo from '@/components/shared/LunalLogo'
import { IconCheck, IconError, IconFolder, IconLock, IconMore, IconUnlink } from '@/icons'
import { useAskDisconnectGithub } from '@/hooks/useAskDisconnectGithub'
import type { GithubStatus } from '@/hooks/useGithub'
import { githubConnected } from '@/lib/onboarding'
import { setGithubReturnTo } from '@/lib/githubReturn'

/**
 * Onboarding's GitHub step: what agents will work on. Two tiles to pick from,
 * your repos (which signs you in to GitHub, then asks for the repos if no
 * account has the app yet) or an empty project, without GitHub. Once it's
 * connected, the account and its repos instead. GitHub sends you back to `returnTo`.
 */
export default function GithubConnect({
  status,
  returnTo,
  without,
}: {
  status: GithubStatus | undefined
  returnTo: string
  /** Starting without GitHub, in an empty project: whether that's what was chosen, and choosing it. */
  without: { chosen: boolean; pending: boolean; onChoose: () => void }
}) {
  if (!status) return <p className="text-[13px] text-fg-muted">Couldn't load GitHub. Refresh to try again.</p>

  if (!status.configured) {
    return (
      <Notice tone="warning" icon={<IconError />}>
        GitHub isn't set up on this server. You can carry on: agents just can't clone repos or open pull requests yet.
      </Notice>
    )
  }

  const back = () => setGithubReturnTo(returnTo)
  if (status.connected && githubConnected(status)) return <Connected status={status} onLeave={back} />

  const signedIn = status.connected && !status.needsReconnect
  return (
    <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
      <Choice
        href={signedIn ? status.installUrl : status.connectUrl}
        onClick={back}
        mark={<FaGithub />}
        title="Your GitHub repos"
        line={
          signedIn
            ? `Signed in as @${status.account.login}. Now pick the repos agents can use.`
            : status.connected
              ? 'Your GitHub access expired. Reconnect to use your repos.'
              : 'Agents open pull requests on the repos you pick.'
        }
        action={signedIn ? 'Choose repos' : status.connected ? 'Reconnect GitHub' : 'Connect GitHub'}
      />
      <Choice
        onClick={without.onChoose}
        busy={without.pending}
        chosen={without.chosen}
        mark={<IconFolder />}
        title="An empty project"
        line="Agents build something new. Add GitHub any time."
        action={without.chosen ? 'Continue without GitHub' : 'Start without GitHub'}
      />
    </div>
  )
}

type ConnectedStatus = Extract<GithubStatus, { connected: true }>

/** Whose account it is and where its repos are from, with ways to change them and to disconnect. */
function Connected({ status, onLeave }: { status: ConnectedStatus; onLeave: () => void }) {
  const { account, installations } = status
  const disconnect = useAskDisconnectGithub()
  // One account: straight to its repo settings on GitHub. More: GitHub's account picker.
  const changeUrl = installations.length === 1 ? installations[0]!.settingsUrl : status.installUrl
  // Just their own account's: its name is right above.
  const onlyOwn = installations.length === 1 && installations[0]!.account.toLowerCase() === account.login.toLowerCase()
  const [noPicture, setNoPicture] = useState(!account.avatarUrl)
  return (
    <div className="flex flex-col gap-3">
      <Bridge />
      <div className="flex items-center gap-3 rounded-xl bg-surface px-4 py-3.5 shadow-hairline">
        {noPicture ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-[8px] bg-wash" aria-hidden>
            <FaGithub className="size-[18px]" />
          </span>
        ) : (
          <img src={account.avatarUrl!} alt="" onError={() => setNoPicture(true)} className="size-9 shrink-0 rounded-[8px]" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] leading-5 font-medium">@{account.login}</span>
          <span className="block truncate text-[12.5px] leading-[18px] text-fg-muted">
            {installations.every((installation) => installation.repositorySelection === 'all') ? 'All repos' : 'Picked repos'}
            {!onlyOwn && ` from ${installations.map((installation) => installation.account).join(', ')}`}
          </span>
        </span>
        <a href={changeUrl} onClick={onLeave} className={buttonClass({ size: 'sm', className: 'shrink-0' })}>
          Change repos
        </a>
        <Menu
          className="-mr-2 -ml-1.5 shrink-0"
          trigger={(props) => (
            <IconButton {...props} label="GitHub options" loading={disconnect.pending}>
              <IconMore />
            </IconButton>
          )}
        >
          <MenuItem icon={<IconUnlink />} danger onSelect={() => void disconnect.ask()}>
            Disconnect
          </MenuItem>
        </Menu>
      </div>
      <p className="flex items-center gap-2 px-1 text-[12.5px] text-fg-subtle">
        <IconLock className="size-3.5 shrink-0" />
        Change or remove access any time in your GitHub settings.
      </p>
    </div>
  )
}

/** Lunal and GitHub side by side, joined by a green hairline fading out at both ends, with a small soft-green check in the middle. */
function Bridge() {
  const tile = 'grid size-14 shrink-0 place-items-center rounded-2xl bg-surface shadow-hairline'
  return (
    <div className="flex items-center justify-center py-1" aria-hidden>
      <span className={tile}>
        <LunalLogo size={36} />
      </span>
      <span className="relative mx-3 flex h-6 w-28 items-center">
        <span className="h-px w-full bg-linear-to-r from-transparent via-success/70 to-transparent" />
        {/* On a solid disc of the card's color, so the line stops at its edge. */}
        <span className="absolute left-1/2 -translate-x-1/2 rounded-full bg-surface p-1">
          <span
            className={cx(
              'grid size-5 place-items-center rounded-full bg-success-soft text-success',
              'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--success)_35%,transparent)]',
            )}
          >
            <IconCheck className="size-3" />
          </span>
        </span>
      </span>
      <span className={tile}>
        <FaGithub className="size-8" />
      </span>
    </div>
  )
}
