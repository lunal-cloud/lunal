import { useMemo, useState } from 'react'
import { FaGithub } from 'react-icons/fa'
import { Link } from 'react-router-dom'
import { IconAdd, IconArrowUpRight, IconChevronRight, IconCheckCircle, IconError, IconLock, IconMore, IconUnlink } from '@/icons'
import { rowsClass, SettingsSection } from '@/components/settings/SettingsFrame'
import Badge from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import Menu, { MenuItem } from '@/components/ui/Menu'
import PhoneText from '@/components/ui/PhoneText'
import SearchField from '@/components/ui/SearchField'
import { Loading } from '@/components/ui/Spinner'
import { buttonClass } from '@/components/ui/classes'
import { useAskDisconnectGithub } from '@/hooks/useAskDisconnectGithub'
import { useGithubRepos, useGithubStatus, type GithubInstallation } from '@/hooks/useGithub'
import { setGithubReturnTo } from '@/lib/githubReturn'
import { shortAge } from '@/lib/time'

const RETURN_TO = '/settings/integrations/github'
const back = () => setGithubReturnTo(RETURN_TO)

/** A soft gray chip for states that aren't good or bad news. */
const quiet = 'bg-wash-strong shadow-none'

/** GitHub's state as a chip: connected, expired, or not connected. */
export function GithubState() {
  const status = useGithubStatus().data
  if (!status) return null
  if (!status.configured) return <Badge className={quiet}>Not set up</Badge>
  if (!status.connected) return <Badge className={quiet}>Not connected</Badge>
  if (status.needsReconnect)
    return (
      <Badge tone="danger" icon={<IconError />}>
        Access expired
      </Badge>
    )
  return (
    <Badge tone="success" icon={<IconCheckCircle />}>
      Connected
    </Badge>
  )
}

const Avatar = ({ src, className }: { src?: string | null; className?: string }) =>
  src ? (
    <img src={src} alt="" className={cx('size-9 shrink-0 rounded-[8px] shadow-control', className)} />
  ) : (
    <span className={cx('flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-surface shadow-control', className)}>
      <FaGithub className="size-[18px]" />
    </span>
  )

const Row = ({ children }: { children: React.ReactNode }) => <li className="flex items-center gap-3 py-3">{children}</li>

const Text = ({ title, line }: { title: React.ReactNode; line?: React.ReactNode }) => (
  <div className="min-w-0 flex-1">
    <p className="truncate text-[13.5px] font-medium tracking-[-0.01em]">{title}</p>
    {line && <p className="truncate text-[12.5px] leading-[18px] text-fg-subtle">{line}</p>}
  </div>
)

/** The GitHub page: your account, where the app is installed, and the repositories it reaches. */
export default function GithubSettings() {
  const status = useGithubStatus()
  const disconnect = useAskDisconnectGithub()
  const data = status.data

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-3 pb-8 md:py-8">
      <Link
        to="/settings/integrations"
        className="-ml-2 inline-flex h-7 items-center gap-1 rounded-[6px] px-2 text-[13px] text-fg-muted transition-colors hover:bg-wash hover:text-foreground"
      >
        <IconChevronRight className="size-3.5 rotate-180" /> Integrations
      </Link>

      <header className="mt-6 flex items-center gap-3">
        <Avatar className="size-11" />
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold tracking-[-0.02em]">GitHub</h1>
          <p className="text-[13px] text-fg-muted">
            <PhoneText phone="Repos to clone, and pull requests.">Repositories the agent clones, and where its pull requests go.</PhoneText>
          </p>
        </div>
      </header>

      {status.isLoading ? (
        <Loading className="py-16" />
      ) : status.isError || !data ? (
        <p className="mt-8 text-[13px] text-fg-muted">Couldn't load GitHub.</p>
      ) : !data.configured ? (
        <p className="mt-8 text-[13px] text-fg-muted">GitHub isn't set up on this server yet (missing GitHub App settings).</p>
      ) : !data.connected ? (
        <SettingsSection>
          <ul className={rowsClass}>
            <Row>
              <Text
                title="Your account"
                line={<PhoneText phone="Not connected">Connect GitHub to pick repositories and open pull requests as you.</PhoneText>}
              />
              <a href={data.connectUrl} onClick={back} className={buttonClass({ variant: 'primary', size: 'sm' })}>
                <FaGithub /> <PhoneText phone="Connect">Connect GitHub</PhoneText>
              </a>
            </Row>
          </ul>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection>
            <ul className={rowsClass}>
              <Row>
                <Avatar src={data.account.avatarUrl} />
                <Text
                  title="Your account"
                  line={
                    data.needsReconnect ? (
                      <span className="text-danger">
                        <PhoneText phone="Access expired">@{data.account.login}: access expired, reconnect to keep pushing.</PhoneText>
                      </span>
                    ) : (
                      <PhoneText phone={`@${data.account.login}`}>
                        Connected as @{data.account.login} to clone, push, and open pull requests as you
                      </PhoneText>
                    )
                  }
                />
                {data.needsReconnect ? (
                  <a href={data.connectUrl} onClick={back} className={buttonClass({ variant: 'primary', size: 'sm' })}>
                    Reconnect
                  </a>
                ) : (
                  <span className="flex max-[359px]:hidden">
                    <GithubState />
                  </span>
                )}
                <Menu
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
              </Row>
            </ul>
          </SettingsSection>

          <SettingsSection
            title="Connections"
            description={
              <PhoneText phone="Where the Lunal app is installed.">Accounts and organizations the Lunal app is installed on.</PhoneText>
            }
          >
            <ul className={rowsClass}>
              {data.installations.map((installation) => (
                <InstallationRow key={installation.id} installation={installation} />
              ))}
              <Row>
                <span className="flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-wash text-fg-muted">
                  <IconAdd className="size-4" />
                </span>
                <Text
                  title={<PhoneText phone="Add an account">Add an account or organization</PhoneText>}
                  line={
                    data.installations.length ? (
                      <PhoneText phone="Or change its repositories.">Or change which repositories the app can reach.</PhoneText>
                    ) : (
                      <PhoneText phone="To give it repositories.">Install the app to give it repositories.</PhoneText>
                    )
                  }
                />
                <a href={data.installUrl} onClick={back} className={buttonClass({ size: 'sm' })}>
                  Install
                </a>
              </Row>
            </ul>
          </SettingsSection>

          <Repositories installations={data.installations} />
        </>
      )}
    </div>
  )
}

function InstallationRow({ installation }: { installation: GithubInstallation }) {
  return (
    <Row>
      <Avatar src={installation.avatarUrl} />
      <Text
        title={installation.account}
        line={
          <PhoneText phone={installation.repositorySelection === 'all' ? 'All repositories' : 'Selected repositories'}>
            {installation.type === 'Organization' ? 'Organization' : 'User'} ·{' '}
            {installation.repositorySelection === 'all' ? 'all repositories' : 'selected repositories'}
          </PhoneText>
        }
      />
      <Badge tone="success" icon={<IconCheckCircle />} className="max-[359px]:hidden">
        Active
      </Badge>
      <a
        href={installation.settingsUrl}
        target="_blank"
        rel="noreferrer"
        title="Manage on GitHub"
        aria-label={`Manage ${installation.account} on GitHub`}
        className="flex size-8 shrink-0 items-center justify-center rounded-[6px] text-fg-subtle transition-colors hover:bg-wash hover:text-foreground"
      >
        <IconArrowUpRight className="size-4" />
      </a>
    </Row>
  )
}

const PAGE = 20

/** Every repository the app reaches, searchable, a page at a time. */
function Repositories({ installations }: { installations: GithubInstallation[] }) {
  const repos = useGithubRepos(installations.length > 0)
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(PAGE)
  const avatars = useMemo(() => new Map(installations.map((i) => [i.account.toLowerCase(), i.avatarUrl])), [installations])
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (repos.data ?? []).filter((repo) => !q || repo.fullName.toLowerCase().includes(q))
  }, [repos.data, query])

  if (!installations.length) return null
  return (
    <SettingsSection
      title="Repositories"
      description={
        <PhoneText phone="What the agent can clone.">What the agent can clone, and push to where you have write access.</PhoneText>
      }
    >
      <SearchField
        value={query}
        onChange={(value) => {
          setQuery(value)
          setShown(PAGE)
        }}
        label="Search repositories"
        count={repos.data && matches.length}
      />
      {repos.isLoading ? (
        <Loading className="py-10" />
      ) : repos.isError ? (
        <p className="py-6 text-center text-[13px] text-fg-muted">Couldn't load repositories.</p>
      ) : matches.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-fg-muted">{query ? 'No repositories match.' : 'No repositories yet.'}</p>
      ) : (
        <ul className={rowsClass}>
          {matches.slice(0, shown).map((repo) => (
            <Row key={repo.fullName}>
              <Avatar src={avatars.get(repo.fullName.split('/')[0]!.toLowerCase())} className="size-8" />
              <Text
                title={repo.fullName}
                line={[
                  repo.private ? 'Private' : 'Public',
                  repo.defaultBranch,
                  repo.pushedAt && (shortAge(repo.pushedAt) === 'now' ? 'pushed just now' : `pushed ${shortAge(repo.pushedAt)} ago`),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
              {/* A phone keeps the name's room: the line says Private already, and only a repo it can't push to is marked. */}
              {repo.private && <IconLock className="size-3.5 shrink-0 text-fg-faint max-sm:hidden" aria-label="Private" />}
              <Badge className={cx(quiet, repo.canPush && 'max-sm:hidden')}>{repo.canPush ? 'Can push' : 'Read only'}</Badge>
            </Row>
          ))}
        </ul>
      )}
      {/* Below the card, on the page: plain text, no fill. */}
      {matches.length > shown && (
        <button
          type="button"
          onClick={() => setShown((count) => count + PAGE * 2)}
          className="mx-auto mt-2 block px-2 py-1.5 text-[13px] text-fg-muted transition-colors hover:text-foreground"
        >
          Show more
        </button>
      )}
    </SettingsSection>
  )
}
