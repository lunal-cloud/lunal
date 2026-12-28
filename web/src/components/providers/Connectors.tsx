import { useState } from 'react'
import { Link } from 'react-router-dom'
import { IconAdd, IconArrowUpRight, IconDelete, IconEye, IconKey, IconLink, IconMore, IconSync } from '@/icons'
import CopyButton from '@/components/ui/CopyButton'
import Dialog from '@/components/ui/Dialog'
import api from '@/lib/api'
import { Dot } from '@/components/ui/Badge'
import Menu, { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import Button, { IconButton } from '@/components/ui/Button'
import SearchField, { NoMatches } from '@/components/ui/SearchField'
import ProviderMark from '@/components/providers/ProviderMark'
import {
  useDeleteCredential,
  useDestroySandbox,
  machineLabel,
  useVerifyCredential,
  type ConnectorInfo,
  type Credential,
  type CredentialKind,
  type ListedSandbox,
  type ProviderInfo,
  type Sandbox,
} from '@/hooks/useProviders'
import { apiErrorCode, apiErrorMessage } from '@/lib/apiError'
import { machineState } from '@/lib/machines'
import { shortAge } from '@/lib/time'
import { toast } from '@/lib/toast'
import AgentLimits, { limitsAge, planName } from '@/components/agents/AgentLimits'
import PhoneText from '@/components/ui/PhoneText'
import { CONNECTOR_TAGLINES } from '@/lib/connectorTaglines'
import { rowsClass, SettingsSection } from '@/components/settings/SettingsFrame'
import { confirm } from '@/components/ui/ConfirmDialog'

export type DialogState = {
  kind: CredentialKind
  connector: ConnectorInfo
  credential?: Credential
} | null

/**
 * One row per thing you can connect, the connected ones first, each with its
 * keys right under it. The search finds them by name, or by a key's label.
 */
export function ConnectorSection({
  kind,
  catalog,
  credentials,
  sandboxes,
  onOpen,
}: {
  kind: CredentialKind
  catalog: ConnectorInfo[]
  credentials: Credential[]
  sandboxes: Sandbox[]
  onOpen: (dialog: DialogState) => void
}) {
  const [query, setQuery] = useState('')
  const keysOf = (id: string) => credentials.filter((credential) => credential.provider === id)
  const connected = catalog.filter((connector) => keysOf(connector.id).length > 0)
  const rest = catalog.filter((connector) => keysOf(connector.id).length === 0)
  const q = query.trim().toLowerCase()
  const matches = [...connected, ...rest].filter((connector) =>
    [connector.name, ...keysOf(connector.id).map((key) => key.label)].some((text) => text.toLowerCase().includes(q)),
  )
  const what = kind === 'AGENT' ? 'agents' : 'providers'

  return (
    <>
      <SearchField value={query} onChange={setQuery} label={`Search ${what}`} count={matches.length} />
      {matches.length === 0 ? (
        <NoMatches>{`No ${what} match.`}</NoMatches>
      ) : (
        // One card for all: connected ones first, each with its keys under it.
        <ul className={rowsClass}>
          {matches.map((connector) => (
            <ConnectorRow
              key={connector.id}
              connector={connector}
              kind={kind}
              keys={keysOf(connector.id)}
              sandboxes={sandboxes}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </>
  )
}

function ConnectorRow({
  connector,
  kind,
  keys,
  sandboxes,
  onOpen,
}: {
  connector: ConnectorInfo
  kind: CredentialKind
  keys: Credential[]
  sandboxes: Sandbox[]
  onOpen: (dialog: DialogState) => void
}) {
  const pairs = connector.connect === 'pairing'
  return (
    <li>
      <div className="flex items-center gap-3 py-3">
        <ProviderMark id={connector.id} name={connector.name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <h3 className="truncate text-sm font-medium tracking-[-0.01em]">{connector.name}</h3>
            <a
              href={connector.website}
              target="_blank"
              rel="noreferrer"
              aria-label={`${connector.name} website`}
              title={new URL(connector.website).hostname}
              className="flex size-5 shrink-0 items-center justify-center rounded-md text-fg-faint transition-colors hover:bg-wash hover:text-foreground"
            >
              <IconArrowUpRight className="size-3.5" />
            </a>
          </div>
          <p className="truncate text-[12.5px] leading-[18px] text-fg-subtle" title={connector.description}>
            <PhoneText phone={CONNECTOR_TAGLINES[connector.id] ?? connector.description}>{connector.description}</PhoneText>
          </p>
        </div>
        {keys.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<IconAdd />}
            aria-label={pairs ? 'Add machine' : 'Add key'}
            onClick={() => onOpen({ kind, connector })}
          >
            <PhoneText phone={pairs ? 'Machine' : 'Key'}>{pairs ? 'Add machine' : 'Add key'}</PhoneText>
          </Button>
        ) : (
          <Button size="sm" onClick={() => onOpen({ kind, connector })}>
            {pairs ? 'Add machine' : 'Connect'}
          </Button>
        )}
      </div>
      {keys.length > 0 && (
        <ul className="mb-3 flex flex-col rounded-[10px] px-3 shadow-[inset_0_0_0_var(--hairline)_var(--border)] sm:ml-12">
          {keys.map((credential) => (
            <KeyRow
              key={credential.id}
              credential={credential}
              name={connector.name}
              connector={connector}
              isSandbox={kind === 'SANDBOX'}
              activeSandboxes={sandboxes.filter((sandbox) => sandbox.credentialId === credential.id).length}
              onReplace={() => onOpen({ kind, connector, credential })}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/** A connected key: its label and status, with what you can do to it in a menu. */
function KeyRow({
  credential,
  name,
  connector,
  isSandbox,
  activeSandboxes,
  onReplace,
}: {
  credential: Credential
  name: string
  /** For the fields' labels when the key is shown. */
  connector: ConnectorInfo
  /** A sandbox-provider key (it can have running sandboxes), not an agent key. */
  isSandbox: boolean
  activeSandboxes: number
  onReplace: () => void
}) {
  const verify = useVerifyCredential()
  const remove = useDeleteCredential()
  const valid = credential.status === 'VALID'
  const limits = credential.limits
  /** The user's own machine: paired, with no key to show or replace. */
  const machine = credential.machine

  const onVerify = async () => {
    try {
      const result = await verify.mutateAsync(credential.id)
      if (result.status === 'VALID') toast.success(machine ? `${credential.label} is online` : `${name} key works`)
      else
        toast.error(`${name} rejected this key`, {
          description: 'Update it with a new key.',
        })
    } catch (error) {
      toast.error(machine ? `Couldn't reach ${credential.label}` : `Couldn't check ${name}`, {
        description: apiErrorMessage(error),
      })
    }
  }

  const [revealed, setRevealed] = useState<Record<string, string> | null>(null)
  const onShow = async () => {
    try {
      setRevealed((await api.get(`/credentials/${credential.id}/reveal`)).data.data as Record<string, string>)
    } catch (error) {
      toast.error("Couldn't load the key", { description: apiErrorMessage(error) })
    }
  }
  // Each saved field under its label: the API key's, or the subscription login's, or its own name.
  const labelOf = (key: string) =>
    connector.fields.find((field) => field.key === key)?.label ??
    (connector.subscription?.field.key === key ? connector.subscription.field.label : key)

  const onRemove = async () => {
    const ok = await confirm({
      title: `Remove “${credential.label}”?`,
      description: machine ? (
        <RemoveMachineNote online={machine.online} />
      ) : activeSandboxes > 0 ? (
        `This also stops ${activeSandboxes} running sandbox${activeSandboxes === 1 ? '' : 'es'} on ${name}. Tasks using this key won't start until you add another.`
      ) : (
        `Tasks using this ${name} key won't start until you add another.`
      ),
      confirmLabel: 'Remove',
    })
    if (!ok) return
    try {
      await remove.mutateAsync({
        id: credential.id,
        destroySandboxes: activeSandboxes > 0,
      })
      toast.success(`${credential.label} removed`)
    } catch (error) {
      toast.error(apiErrorCode(error) === 'credential_in_use' ? 'Sandboxes are still running' : `Couldn't remove ${credential.label}`, {
        description: apiErrorMessage(error),
      })
    }
  }

  return (
    <li className="border-t border-border py-2.5 first:border-t-0">
      <div className="flex items-center gap-2">
        <Dot className={!valid ? 'text-danger' : machine?.online === false ? 'text-fg-faint' : 'text-success'} />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-2 text-[13px]">
            <span className="truncate font-medium">{credential.label}</span>
            {machine ? (
              <span className="truncate text-[12px] text-fg-subtle">
                {machineLabel(machine)} · {machineState(machine)}
              </span>
            ) : (
              // Not on a phone: the label needs its room.
              <span className="shrink-0 font-mono text-[12px] text-fg-subtle max-sm:hidden">••••{credential.hint}</span>
            )}
            {isSandbox && activeSandboxes > 0 && (
              <span className="shrink-0 rounded-[5px] bg-success-soft px-1.5 py-px text-[11.5px] font-medium text-success tabular-nums">
                {activeSandboxes} running
              </span>
            )}
            {limits?.plan && (
              <span className="shrink-0 rounded-[5px] bg-wash-strong px-1.5 py-px text-[11.5px] font-medium text-fg-muted">
                {planName(limits.plan)} plan
              </span>
            )}
          </p>
          {!valid && (
            <p className="truncate text-[12.5px] leading-[18px] text-danger">{credential.lastError || 'This key stopped working.'}</p>
          )}
        </div>
        {limits && (
          <span className="hidden shrink-0 text-[11.5px] text-fg-faint sm:inline" title={new Date(limits.at).toLocaleString()}>
            Usage as of {limitsAge(limits)}
          </span>
        )}
        {credential.kind === 'AGENT' && valid && (
          <IconButton label="Check usage" onClick={onVerify} loading={verify.isPending}>
            <IconSync />
          </IconButton>
        )}
        {!valid && (
          <Button size="sm" onClick={onReplace}>
            {machine ? 'Pair again' : 'Update key'}
          </Button>
        )}
        <Menu
          trigger={(props) => (
            <IconButton {...props} label={`${credential.label} options`} loading={remove.isPending}>
              <IconMore />
            </IconButton>
          )}
        >
          <MenuItem icon={<IconSync />} onSelect={onVerify}>
            {machine ? 'Check connection' : credential.kind === 'AGENT' ? 'Check key and usage' : 'Check key'}
          </MenuItem>
          {!machine && (
            <MenuItem icon={<IconEye />} onSelect={() => void onShow()}>
              Show key
            </MenuItem>
          )}
          <MenuItem icon={machine ? <IconLink /> : <IconKey />} onSelect={onReplace}>
            {machine ? 'Pair again' : 'Replace key'}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<IconDelete />} danger onSelect={onRemove}>
            Remove
          </MenuItem>
        </Menu>
      </div>
      {limits && <AgentLimits limits={limits} className="mt-2.5 pl-4" />}
      <Dialog
        open={!!revealed}
        onClose={() => setRevealed(null)}
        width="md"
        title={`${credential.label} · ${name}`}
        description="What's saved for this key. Only you can see it."
      >
        <div className="flex flex-col gap-3">
          {Object.entries(revealed ?? {}).map(([key, value]) => (
            <div key={key}>
              <p className="mb-1.5 text-[12.5px] font-medium text-fg-muted">{labelOf(key)}</p>
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 rounded-lg bg-wash px-3 py-2 font-mono text-[12.5px] leading-5 break-all whitespace-pre-wrap">
                  {value}
                </code>
                <CopyButton text={value} />
              </div>
            </div>
          ))}
        </div>
      </Dialog>
    </li>
  )
}

/** What happens to a removed machine's containers: an offline one keeps them until they're deleted there. */
function RemoveMachineNote({ online }: { online: boolean }) {
  if (online) return <>Its containers are deleted, with any work in them that wasn’t pushed.</>
  return (
    <>
      It’s offline, so its containers stay on it, and its tasks can’t use them any more. They’re stopped when its worker is back. To delete
      them, run <code className="font-mono text-[12px] text-foreground">npx lunal-cli@latest worker remove</code> on it. To keep its tasks,
      use Pair again instead.
    </>
  )
}

/** Each state in words, its dot, and its place in the list. */
const STATES: Record<Sandbox['status'], { label: string; dot: string; order: number }> = {
  STARTING: { label: 'Starting', dot: 'text-info', order: 0 },
  RUNNING: { label: 'Running', dot: 'text-success', order: 1 },
  STOPPED: { label: 'Paused', dot: 'text-fg-faint', order: 2 },
  ERROR: { label: 'Failed', dot: 'text-danger', order: 3 },
  TERMINATED: { label: 'Ended', dot: 'text-fg-faint', order: 4 },
}

/** The user's sandboxes, running first: what each is for, where, and when it was last used. */
export function SandboxList({
  sandboxes,
  credentials,
  providersById,
  checking,
  onCheck,
  className,
}: {
  sandboxes: ListedSandbox[]
  credentials: Credential[]
  providersById: Map<string, ProviderInfo>
  /** The providers are being asked for their current state. */
  checking: boolean
  onCheck: () => void
  className?: string
}) {
  const destroy = useDestroySandbox()
  if (sandboxes.length === 0) return null

  const sorted = [...sandboxes].sort(
    (a, b) => STATES[a.status].order - STATES[b.status].order || b.lastActiveAt.localeCompare(a.lastActiveAt),
  )
  const paused = sandboxes.filter((sandbox) => sandbox.status === 'STOPPED').length
  const running = sandboxes.length - paused
  const counts = [running > 0 && `${running} running`, paused > 0 && `${paused} paused`].filter(Boolean).join(', ')
  /** The key's label, where its provider has several. */
  const keyLabel = (sandbox: Sandbox) => {
    const keys = credentials.filter((credential) => credential.provider === sandbox.provider)
    return keys.length > 1 ? keys.find((key) => key.id === sandbox.credentialId)?.label : undefined
  }

  const onDestroy = async (sandbox: ListedSandbox) => {
    const ok = await confirm({
      title: 'Terminate this sandbox?',
      description: `It's deleted from ${providersById.get(sandbox.provider)?.name ?? sandbox.provider}, with any changes that weren't pushed.${sandbox.task ? ' The task stays: your next message starts a new sandbox.' : ''}`,
      confirmLabel: 'Terminate',
    })
    if (!ok) return
    try {
      await destroy.mutateAsync(sandbox.id)
      toast.success('Sandbox terminated')
    } catch (error) {
      toast.error("Couldn't terminate sandbox", {
        description: apiErrorMessage(error),
      })
    }
  }

  return (
    <SettingsSection
      title="Your sandboxes"
      description={<PhoneText phone={`${counts}.`}>{counts}. Ones you delete at the provider leave this list too.</PhoneText>}
      className={className}
      action={
        <IconButton label="Check with the providers now" onClick={onCheck} loading={checking}>
          <IconSync />
        </IconButton>
      }
    >
      <ul className={rowsClass}>
        {sorted.map((sandbox) => {
          const state = STATES[sandbox.status]
          const name = providersById.get(sandbox.provider)?.name ?? sandbox.provider
          const age = shortAge(sandbox.lastActiveAt)
          const id = sandbox.externalId ?? sandbox.id
          return (
            <li key={sandbox.id} className="flex items-center gap-3 py-3">
              <ProviderMark id={sandbox.provider} name={name} />
              <div className="min-w-0 flex-1">
                {sandbox.task ? (
                  <Link to={`/tasks/${sandbox.task.id}`} className="block truncate text-sm font-medium tracking-[-0.01em] hover:underline">
                    {sandbox.task.title}
                  </Link>
                ) : (
                  <p className="truncate text-sm font-medium tracking-[-0.01em] text-fg-muted">No task</p>
                )}
                <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] leading-[18px] text-fg-subtle">
                  <Dot live={sandbox.status === 'STARTING'} className={state.dot} />
                  <span className="shrink-0" title={`Started ${new Date(sandbox.createdAt).toLocaleString()}`}>
                    <PhoneText phone={`${state.label} · ${age === 'now' ? 'used just now' : `used ${age} ago`}`}>
                      {[state.label, name, keyLabel(sandbox), age === 'now' ? 'used just now' : `used ${age} ago`]
                        .filter(Boolean)
                        .join(' · ')}
                    </PhoneText>
                  </span>
                  <span className="hidden truncate font-mono text-[11.5px] text-fg-faint sm:inline" title={id}>
                    {id}
                  </span>
                </p>
              </div>
              <Button
                size="sm"
                icon={<IconDelete />}
                aria-label="Terminate"
                className="max-sm:w-9 max-sm:px-0! hover:border-transparent! hover:bg-danger-soft! hover:text-danger!"
                onClick={() => void onDestroy(sandbox)}
              >
                <span className="max-sm:hidden">Terminate</span>
              </Button>
            </li>
          )
        })}
      </ul>
    </SettingsSection>
  )
}
