import { useState } from 'react'
import AgentLogo from '@/components/agents/AgentLogo'
import ConnectProviderDialog from '@/components/providers/ConnectProviderDialog'
import SandboxLogo from '@/components/providers/SandboxLogo'
import Menu, { MenuItem } from '@/components/ui/Menu'
import { cx } from '@/components/ui/cx'
import { IconCheck, IconChevronDown } from '@/icons'
import type { ConnectorInfo, Credential, CredentialKind } from '@/hooks/useProviders'

/** The ones most people pick, shown as tiles with what they take or are in a few words; the rest are in the dropdown. */
const FEATURED: Record<CredentialKind, { id: string; line: string }[]> = {
  AGENT: [
    { id: 'claude-code', line: 'Claude plan or API key' },
    { id: 'codex', line: 'ChatGPT plan or API key' },
    { id: 'opencode', line: 'Copilot, or any provider' },
  ],
  SANDBOX: [
    { id: 'modal', line: 'Fast containers, with GPUs' },
    { id: 'vercel', line: 'Runs on your Vercel account' },
    { id: 'sprites', line: 'By Fly.io, with a 100 GB disk' },
  ],
}

/**
 * Onboarding's agent and sandbox steps: the popular ones as tiles (a check on
 * those connected), and a dropdown with the rest. Picking one opens its
 * connect form over the page.
 */
export default function ConnectorSelect({
  kind,
  catalog,
  credentials,
}: {
  kind: CredentialKind
  catalog: ConnectorInfo[]
  credentials: Credential[]
}) {
  const [connecting, setConnecting] = useState<ConnectorInfo | null>(null)
  const connected = credentials.filter((c) => c.kind === kind && c.status === 'VALID')
  const connectedIds = new Set(connected.map((c) => c.provider))
  const logo = (id: string, className = 'size-4') =>
    kind === 'AGENT' ? <AgentLogo agent={id} className={className} /> : <SandboxLogo provider={id} className={className} />

  const featured = FEATURED[kind].flatMap(({ id, line }) => {
    const item = catalog.find((entry) => entry.id === id)
    return item ? [{ item, line }] : []
  })
  const rest = catalog.filter((entry) => !featured.some(({ item }) => item === entry))

  return (
    <div className="flex flex-col gap-3">
      {/* The popular ones, a click away. */}
      <div className="grid grid-cols-3 gap-2">
        {featured.map(({ item, line }) => {
          const done = connectedIds.has(item.id)
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setConnecting(item)}
              className="relative flex flex-col rounded-xl bg-surface p-3.5 text-left shadow-hairline transition-colors duration-150 hover:bg-surface-hover max-sm:items-center max-sm:px-2 max-sm:text-center"
            >
              <span className="grid size-10 place-items-center rounded-xl bg-wash">{logo(item.id, 'size-5')}</span>
              <span className="mt-3 text-[13.5px] leading-5 font-medium">{item.name}</span>
              {/* No room for it on a phone. */}
              <span className="text-[12.5px] leading-[18px] text-fg-muted max-sm:hidden">{line}</span>
              {done && (
                <span
                  className="absolute top-3 right-3 grid size-5 place-items-center rounded-full bg-success-soft text-success max-sm:top-2 max-sm:right-2"
                  title="Connected"
                >
                  <IconCheck className="size-3" />
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* Everything else. */}
      <Menu
        align="start"
        className="w-full"
        // As wide as the box it opens from; long lists scroll.
        width="w-[min(33rem,calc(100vw-3rem))] max-h-80 overflow-y-auto"
        trigger={(props) => (
          <button
            type="button"
            {...props}
            className={cx(
              'flex h-11 w-full items-center gap-3 rounded-xl bg-surface px-3.5 text-left text-[13.5px] shadow-hairline transition-colors hover:bg-surface-hover',
              props['aria-expanded'] && 'bg-surface-hover',
            )}
          >
            <span className="flex -space-x-1.5" aria-hidden>
              {rest.slice(0, 4).map((item) => (
                <span key={item.id} className="grid size-6 place-items-center rounded-full bg-wash-strong ring-2 ring-surface">
                  {logo(item.id, 'size-3.5')}
                </span>
              ))}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">
              {rest.length} more {kind === 'AGENT' ? 'agents' : 'providers'}
            </span>
            <IconChevronDown
              className={cx('size-4 shrink-0 text-fg-subtle transition-transform duration-200', props['aria-expanded'] && 'rotate-180')}
            />
          </button>
        )}
      >
        {rest.map((item) => (
          <MenuItem
            key={item.id}
            icon={logo(item.id)}
            hint={connectedIds.has(item.id) ? 'Connected' : undefined}
            onSelect={() => setConnecting(item)}
          >
            {item.name}
          </MenuItem>
        ))}
      </Menu>

      <ConnectProviderDialog provider={connecting} kind={kind} onClose={() => setConnecting(null)} />
    </div>
  )
}
