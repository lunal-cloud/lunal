import { useState } from 'react'
import { FaSlack } from 'react-icons/fa'
import { Link } from 'react-router-dom'
import type { SlackChannelRuleView, SlackInstallationStatus, SlackOutputMode } from '@lunal/shared'
import { IconAdd, IconCheckCircle, IconChevronRight, IconError, IconDelete, IconUnlink } from '@/icons'
import { rowsClass, SettingRow, SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import Badge from '@/components/ui/Badge'
import Button, { IconButton } from '@/components/ui/Button'
import { confirm } from '@/components/ui/ConfirmDialog'
import { cx } from '@/components/ui/cx'
import Segmented from '@/components/ui/Segmented'
import PhoneText from '@/components/ui/PhoneText'
import { Loading } from '@/components/ui/Spinner'
import { useEnvironments } from '@/hooks/useEnvironments'
import { useCredentials } from '@/hooks/useProviders'
import {
  useDeleteSlackChannel,
  useDisconnectSlackInstallation,
  useGrantSlackAdmin,
  useRemoveSlackAdmin,
  useSlackAdmins,
  useSlackAvailableChannels,
  useSlackOverview,
  useStartSlackInstall,
  useUnlinkSlackIdentity,
  useUpdateSlackLinkDefaults,
  useUpdateSlackPolicy,
  useUpsertSlackChannel,
  type SlackChannelRuleInput,
  type SlackWorkspaceSummary,
} from '@/hooks/useSlack'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

const quiet = 'bg-wash-strong shadow-none'

const OPTIONAL_SCOPES = [
  { id: 'channels:history', label: 'Public channel history' },
  { id: 'users:read', label: 'Names in imported Slack quotes' },
  { id: 'groups:history', label: 'Private channel history' },
  { id: 'files:read', label: 'File import' },
] as const

const statusBadge = (status: SlackInstallationStatus, hasMissingRequired: boolean) => {
  if (status === 'DISCONNECTED') return <Badge className={quiet}>Disconnected</Badge>
  if (status === 'RECONNECT_REQUIRED') {
    return (
      <Badge tone="danger" icon={<IconError />}>
        Reconnect required
      </Badge>
    )
  }
  if (hasMissingRequired) {
    return (
      <Badge tone="warning" icon={<IconError />}>
        Missing scopes
      </Badge>
    )
  }
  return (
    <Badge tone="success" icon={<IconCheckCircle />}>
      Active
    </Badge>
  )
}

/** Slack's overall state as a chip on the Integrations overview page. */
export function SlackState() {
  const overview = useSlackOverview().data
  if (!overview) return null
  if (!overview.configured || !overview.enabled) return <Badge className={quiet}>Disabled</Badge>
  if (overview.installations.length === 0) return <Badge className={quiet}>Not connected</Badge>
  const needsReconnect = overview.installations.some((w) => w.installation.status === 'RECONNECT_REQUIRED')
  if (needsReconnect) {
    return (
      <Badge tone="danger" icon={<IconError />}>
        Reconnect required
      </Badge>
    )
  }
  const activeCount = overview.installations.filter((w) => w.installation.status === 'ACTIVE').length
  if (activeCount === 0) return <Badge className={quiet}>Disconnected</Badge>
  return (
    <Badge tone="success" icon={<IconCheckCircle />}>
      {activeCount === 1 ? 'Active' : `${activeCount} active`}
    </Badge>
  )
}

function Toggle({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors duration-150',
        checked ? 'bg-primary' : 'bg-wash-strong',
        disabled && 'cursor-not-allowed opacity-45',
      )}
    >
      <span
        className={cx(
          'inline-block size-4 rounded-full bg-surface shadow-pill transition-transform duration-150',
          checked ? 'translate-x-5' : 'translate-x-1',
        )}
      />
    </button>
  )
}

const channelFieldClass = 'h-8 max-sm:h-10 min-w-0 rounded-[8px] bg-wash px-2.5 text-[12.5px] text-foreground'

function ChannelPolicyFields({
  rule,
  environments,
  agents,
  disabled,
  onSave,
}: {
  rule: SlackChannelRuleView
  environments: readonly { id: string; name: string }[]
  agents: readonly { id: string; label: string }[]
  disabled: boolean
  onSave: (patch: SlackChannelRuleInput) => Promise<void>
}) {
  return (
    <details className="basis-full">
      <summary className="cursor-pointer text-[12.5px] max-sm:py-2 text-fg-muted">Channel defaults and overrides</summary>
      <form
        key={rule.policyVersion}
        className="mt-3 grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const value = (name: string) => String(fields.get(name) ?? '').trim() || null
          const override = (name: string) => {
            const setting = value(name)
            return setting === null ? null : setting === 'true'
          }
          const output = value('outputMode')
          const values = {
            defaultEnvironmentId: value('defaultEnvironmentId'),
            defaultAgentCredentialId: value('defaultAgentCredentialId'),
            defaultModel: value('defaultModel'),
            defaultEffort: value('defaultEffort'),
            threadContextEnabled: override('threadContextEnabled'),
            fileImportEnabled: override('fileImportEnabled'),
            outputMode: output === 'SUMMARY' || output === 'STATUS_AND_LINK' ? output : null,
          } satisfies SlackChannelRuleInput
          const patch = Object.fromEntries(Object.entries(values).filter(([key, value]) => rule[key as keyof typeof values] !== value))
          if (Object.keys(patch).length) void onSave(patch)
        }}
      >
        <label className="grid gap-1 text-[12.5px]">
          Default environment
          <select
            name="defaultEnvironmentId"
            defaultValue={rule.defaultEnvironmentId ?? ''}
            className={channelFieldClass}
            disabled={disabled}
          >
            <option value="">Use requester default</option>
            {rule.defaultEnvironmentId && !environments.some(({ id }) => id === rule.defaultEnvironmentId) && (
              <option value={rule.defaultEnvironmentId}>Current environment (unavailable)</option>
            )}
            {environments.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-[12.5px]">
          Default agent credential
          <select
            name="defaultAgentCredentialId"
            defaultValue={rule.defaultAgentCredentialId ?? ''}
            className={channelFieldClass}
            disabled={disabled}
          >
            <option value="">Use workspace default</option>
            {rule.defaultAgentCredentialId && !agents.some(({ id }) => id === rule.defaultAgentCredentialId) && (
              <option value={rule.defaultAgentCredentialId}>Current credential (unavailable)</option>
            )}
            {agents.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-[12.5px]">
          Default model ID
          <input
            name="defaultModel"
            defaultValue={rule.defaultModel ?? ''}
            maxLength={200}
            className={channelFieldClass}
            disabled={disabled}
          />
        </label>
        <label className="grid gap-1 text-[12.5px]">
          Default effort
          <input
            name="defaultEffort"
            defaultValue={rule.defaultEffort ?? ''}
            maxLength={64}
            className={channelFieldClass}
            disabled={disabled}
          />
        </label>
        {(
          [
            ['threadContextEnabled', 'Thread context', rule.threadContextEnabled],
            ['fileImportEnabled', 'File import', rule.fileImportEnabled],
          ] as const
        ).map(([name, label, enabled]) => (
          <label key={name} className="grid gap-1 text-[12.5px]">
            {label}
            <select name={name} defaultValue={enabled === null ? '' : String(enabled)} className={channelFieldClass} disabled={disabled}>
              <option value="">Inherit workspace policy</option>
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
        ))}
        <label className="grid gap-1 text-[12.5px]">
          Output visibility
          <select name="outputMode" defaultValue={rule.outputMode ?? ''} className={channelFieldClass} disabled={disabled}>
            <option value="">Status &amp; link (default)</option>
            <option value="STATUS_AND_LINK">Status &amp; link</option>
            <option value="SUMMARY">Summaries and verified PRs</option>
          </select>
        </label>
        <div className="flex items-end">
          <Button size="sm" type="submit" disabled={disabled}>
            Save channel settings
          </Button>
        </div>
      </form>
    </details>
  )
}

function WorkspaceCard({ summary, enabled }: { summary: SlackWorkspaceSummary; enabled: boolean }) {
  const { installation, link, channelRules, scopeWarnings } = summary
  const isAdmin = installation.isAdmin
  const isActive = installation.status === 'ACTIVE'

  const envs = useEnvironments()
  const credentials = useCredentials()
  const agentCredentials = (credentials.data ?? []).filter((credential) => credential.kind === 'AGENT' && credential.status === 'VALID')
  const startInstall = useStartSlackInstall()
  const disconnect = useDisconnectSlackInstallation()
  const updatePolicy = useUpdateSlackPolicy()
  const updateDefaults = useUpdateSlackLinkDefaults()
  const unlink = useUnlinkSlackIdentity()
  const upsertChannel = useUpsertSlackChannel()
  const deleteChannel = useDeleteSlackChannel()
  const grantAdmin = useGrantSlackAdmin()
  const removeAdmin = useRemoveSlackAdmin()

  const admins = useSlackAdmins(installation.id, isAdmin && enabled)
  const availableChannels = useSlackAvailableChannels(installation.id, isAdmin && isActive && enabled)

  const [selectedScopes, setSelectedScopes] = useState<string[]>([])
  const [allowlistDraft, setAllowlistDraft] = useState(() => installation.allowedSlackUserIds.join(', '))
  const [newChannelId, setNewChannelId] = useState('')
  const [newAdminUserId, setNewAdminUserId] = useState('')

  const hasHistoryScope = installation.capabilities.publicChannelHistory || installation.capabilities.privateChannelHistory
  const hasDmHistory = installation.dmEnabled && installation.capabilities.dms
  const hasFileScope = installation.capabilities.fileImport

  const onReauthorize = async (extraScopes?: string[]) => {
    try {
      const result = await startInstall.mutateAsync({
        installationId: installation.id,
        optionalScopes: extraScopes ?? selectedScopes,
      })
      window.location.assign(result.authorizeUrl)
    } catch (error) {
      toast.error("Couldn't start Slack reauthorization", { description: apiErrorMessage(error) })
    }
  }

  const onDisconnect = async () => {
    const ok = await confirm({
      title: `Disconnect ${installation.teamName ?? installation.slackTeamId}?`,
      description:
        'Lunal will immediately clear the bot token and stop handling commands or events. Your policy settings are preserved if you reconnect later.',
      confirmLabel: 'Disconnect',
    })
    if (!ok) return
    try {
      const result = await disconnect.mutateAsync(installation.id)
      if (result.warning) {
        toast.info('Workspace disconnected', { description: result.warning })
      } else {
        toast.success('Workspace disconnected')
      }
    } catch (error) {
      toast.error("Couldn't disconnect workspace", { description: apiErrorMessage(error) })
    }
  }

  const onUnlink = async () => {
    const ok = await confirm({
      title: 'Unlink Slack account?',
      description: `Your personal link in ${installation.teamName ?? installation.slackTeamId} will be removed immediately. Other members are unaffected.`,
      confirmLabel: 'Unlink',
    })
    if (!ok) return
    try {
      await unlink.mutateAsync(installation.id)
      toast.success('Slack account unlinked')
    } catch (error) {
      toast.error("Couldn't unlink Slack account", { description: apiErrorMessage(error) })
    }
  }

  const onPolicyPatch = async (patch: Parameters<typeof updatePolicy.mutateAsync>[0]['patch']) => {
    try {
      await updatePolicy.mutateAsync({ installationId: installation.id, patch })
      toast.success('Workspace policy updated')
    } catch (error) {
      toast.error("Couldn't update policy", { description: apiErrorMessage(error) })
    }
  }

  const onSaveAllowlist = async () => {
    const ids = allowlistDraft
      .split(/[\s,]+/)
      .map((id) => id.trim())
      .filter(Boolean)
    await onPolicyPatch({ allowedSlackUserIds: ids })
  }

  const onAddChannel = async () => {
    const channelId = newChannelId.trim()
    if (!channelId) return
    try {
      await upsertChannel.mutateAsync({
        installationId: installation.id,
        channelId,
        rule: { enabled: true },
      })
      setNewChannelId('')
      toast.success('Channel enabled')
    } catch (error) {
      toast.error("Couldn't configure channel", { description: apiErrorMessage(error) })
    }
  }

  const onToggleChannel = async (rule: SlackChannelRuleView, patch: SlackChannelRuleInput, successMessage?: string) => {
    try {
      await upsertChannel.mutateAsync({
        installationId: installation.id,
        channelId: rule.slackChannelId,
        rule: patch,
      })
      if (successMessage) toast.success(successMessage)
    } catch (error) {
      toast.error("Couldn't update channel", { description: apiErrorMessage(error) })
    }
  }

  const onDeleteChannel = async (rule: SlackChannelRuleView) => {
    const ok = await confirm({
      title: `Remove #${rule.channelName ?? rule.slackChannelId}?`,
      description: 'Lunal will stop responding in this channel until it is re-enabled.',
      confirmLabel: 'Remove',
    })
    if (!ok) return
    try {
      await deleteChannel.mutateAsync({
        installationId: installation.id,
        channelId: rule.slackChannelId,
      })
      toast.success('Channel removed')
    } catch (error) {
      toast.error("Couldn't remove channel", { description: apiErrorMessage(error) })
    }
  }

  const onGrantAdmin = async () => {
    const userId = newAdminUserId.trim()
    if (!userId) return
    try {
      await grantAdmin.mutateAsync({ installationId: installation.id, userId })
      setNewAdminUserId('')
      toast.success('Integration admin added')
    } catch (error) {
      toast.error("Couldn't add admin", { description: apiErrorMessage(error) })
    }
  }

  const onRemoveAdmin = async (userId: string) => {
    const ok = await confirm({
      title: 'Remove integration admin?',
      description: 'They will lose access to workspace policy, channels, and reconnection settings.',
      confirmLabel: 'Remove',
    })
    if (!ok) return
    try {
      await removeAdmin.mutateAsync({ installationId: installation.id, userId })
      toast.success('Integration admin removed')
    } catch (error) {
      toast.error("Couldn't remove admin", { description: apiErrorMessage(error) })
    }
  }

  const configuredIds = new Set(channelRules.map((rule) => rule.slackChannelId))
  const unconfiguredChannels = (availableChannels.data ?? []).filter((ch) => !configuredIds.has(ch.id))

  return (
    <div className="mt-10 first:mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-surface shadow-control">
            <FaSlack className="size-[18px]" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold tracking-[-0.015em]">{installation.teamName ?? 'Slack workspace'}</h2>
              {statusBadge(installation.status, installation.missingRequiredScopes.length > 0)}
              {isAdmin && <Badge tone="info">Admin</Badge>}
            </div>
            <p className="font-mono text-[12px] text-fg-subtle">{installation.slackTeamId}</p>
          </div>
        </div>
      </div>

      {/* 1. Workspace installation */}
      <SettingsSection
        title="Workspace installation"
        description={
          <PhoneText phone="Its status, and what Lunal may do in it.">
            Connection status and Slack permissions granted to Lunal for this workspace.
          </PhoneText>
        }
        className="mt-4!"
      >
        <div className={rowsClass}>
          <SettingRow
            title="Status"
            description={
              installation.status === 'RECONNECT_REQUIRED'
                ? 'The bot token was revoked or rejected by Slack. An integration admin must reconnect.'
                : installation.status === 'DISCONNECTED'
                  ? 'This workspace is disconnected. No Slack events or commands are processed.'
                  : installation.missingRequiredScopes.length > 0
                    ? `Missing required scopes: ${installation.missingRequiredScopes.join(', ')}`
                    : `Version ${installation.version} · Policy v${installation.policyVersion}`
            }
          >
            {isAdmin && enabled && (
              <div className="flex items-center gap-2">
                {installation.status !== 'DISCONNECTED' && (
                  <Button variant="ghost" onClick={() => void onDisconnect()} loading={disconnect.isPending}>
                    Disconnect
                  </Button>
                )}
                <Button onClick={() => void onReauthorize()} loading={startInstall.isPending}>
                  {installation.status === 'ACTIVE' ? 'Reauthorize' : 'Reconnect'}
                </Button>
              </div>
            )}
          </SettingRow>

          {isAdmin && enabled && (
            <SettingRow
              title="Optional scopes"
              description={
                <PhoneText phone="Pick some, then reauthorize to add them.">
                  Reauthorization can add Slack permissions. To remove granted permissions, disconnect or uninstall the app and reconnect
                  with fewer scopes.
                </PhoneText>
              }
              top
            >
              <div className="flex flex-col items-end gap-2 max-sm:w-full max-sm:items-stretch max-sm:gap-0">
                {OPTIONAL_SCOPES.map((scope) => {
                  const granted = isActive && installation.grantedScopes.includes(scope.id)
                  return (
                    <label key={scope.id} className="flex cursor-pointer items-center gap-2 text-[12.5px] max-sm:h-10">
                      <input
                        type="checkbox"
                        checked={granted || selectedScopes.includes(scope.id)}
                        disabled={granted}
                        onChange={(event) => {
                          setSelectedScopes((prev) =>
                            event.target.checked ? [...new Set([...prev, scope.id])] : prev.filter((item) => item !== scope.id),
                          )
                        }}
                      />
                      <span className="max-sm:flex-1">{scope.label}</span>
                      <Badge tone={granted ? 'success' : 'neutral'}>{granted ? 'Granted' : 'Not granted'}</Badge>
                    </label>
                  )
                })}
              </div>
            </SettingRow>
          )}

          {scopeWarnings.length > 0 && (
            <div className="space-y-1 bg-warning-soft/60 py-3 text-[12.5px] text-warning">
              {scopeWarnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          )}
        </div>
      </SettingsSection>

      {/* 2. Personal link */}
      <SettingsSection
        title="Personal link"
        description={
          <PhoneText phone="You in this workspace. Your keys stay private.">
            Your personal Slack identity in this workspace. Linking never shares your private credentials or environments.
          </PhoneText>
        }
        className="mt-6!"
      >
        <div className={rowsClass}>
          <SettingRow
            title={
              <span className="flex items-center gap-2">
                <span>Slack account</span>
                <Badge tone={link ? 'success' : 'neutral'}>{link ? 'Linked' : 'Not linked'}</Badge>
              </span>
            }
            description={
              link
                ? `${link.slackDisplayName ?? link.slackUsername ?? link.slackUserId} (${link.slackUserId})`
                : 'Run `/lunal link` in this Slack workspace to generate a single-use confirmation link.'
            }
          >
            {link && enabled && (
              <Button variant="ghost" icon={<IconUnlink />} onClick={() => void onUnlink()} loading={unlink.isPending}>
                Unlink
              </Button>
            )}
          </SettingRow>

          {link && enabled && (
            <SettingRow
              title="Personal default environment"
              description={
                <PhoneText phone="For tasks you start from this workspace.">
                  Optional default environment used for your own tasks started from this workspace.
                </PhoneText>
              }
            >
              <select
                aria-label="Personal default environment"
                value={link.defaultEnvironmentId ?? ''}
                disabled={updateDefaults.isPending}
                onChange={(event) => {
                  const defaultEnvironmentId = event.target.value || null
                  void updateDefaults
                    .mutateAsync({ installationId: installation.id, defaultEnvironmentId })
                    .then(() => toast.success('Default environment updated'))
                    .catch((error) => toast.error("Couldn't update default environment", { description: apiErrorMessage(error) }))
                }}
                className="h-9 max-w-[240px] max-sm:h-10 max-sm:w-full max-sm:max-w-none rounded-[8px] bg-wash px-3 text-[13px] text-foreground shadow-[inset_0_0_0_var(--hairline)_var(--border)] outline-none"
              >
                <option value="">None</option>
                {(envs.data ?? []).map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            </SettingRow>
          )}
        </div>
      </SettingsSection>

      {/* 3. Workspace policy (admin-only) */}
      {isAdmin && (
        <SettingsSection
          title="Workspace policy"
          description={
            <PhoneText phone="Where Lunal works, for whom, and what it posts.">
              Control where Lunal can be used, who can invoke it, and what it posts back to Slack.
            </PhoneText>
          }
          className="mt-6!"
        >
          <div className={rowsClass}>
            <SettingRow
              title="Direct messages"
              description={
                <PhoneText phone="Start and track tasks in DMs.">
                  Allow linked members to start and track tasks in private DMs with Lunal.
                </PhoneText>
              }
            >
              <Toggle
                label="Allow direct messages"
                checked={installation.dmEnabled}
                disabled={!enabled || updatePolicy.isPending}
                onChange={(dmEnabled) => void onPolicyPatch({ dmEnabled })}
              />
            </SettingRow>

            <SettingRow
              title="Direct message output"
              description={
                <PhoneText phone="What Lunal posts in DMs.">
                  Choose what Lunal posts in direct messages. Enable summaries and PR cards separately for each channel.
                </PhoneText>
              }
            >
              <Segmented<SlackOutputMode>
                label="Output visibility"
                fill
                size="sm"
                value={installation.defaultOutputMode}
                onChange={(defaultOutputMode) => {
                  if (!enabled) return
                  void onPolicyPatch({ defaultOutputMode })
                }}
                options={[
                  { value: 'STATUS_AND_LINK', label: 'Status & link' },
                  { value: 'SUMMARY', label: 'Summary' },
                ]}
              />
            </SettingRow>

            <SettingRow
              title={
                <span className="flex items-center gap-2">
                  <span>Thread context import</span>
                  {!hasHistoryScope && <Badge tone="warning">Channel scopes missing</Badge>}
                </span>
              }
              description={
                hasHistoryScope ? (
                  <PhoneText phone="Use the thread’s messages as context.">
                    Allow importing surrounding thread messages as task context.
                  </PhoneText>
                ) : hasDmHistory ? (
                  <PhoneText phone="Available in bot DMs.">
                    Thread context is available in bot DMs. Grant channel history scopes to use it in channels.
                  </PhoneText>
                ) : (
                  <PhoneText phone="Enable bot DMs or grant channel history.">
                    Enable bot DMs or grant channel history scopes to use thread context.
                  </PhoneText>
                )
              }
            >
              <div className="flex items-center gap-2">
                {!hasHistoryScope && enabled && (
                  <Button
                    size="sm"
                    onClick={() => void onReauthorize([...new Set([...selectedScopes, 'channels:history', 'groups:history'])])}
                  >
                    Grant scope
                  </Button>
                )}
                <Toggle
                  label="Allow thread context import"
                  checked={installation.threadContextEnabled}
                  disabled={!enabled || updatePolicy.isPending || (!hasHistoryScope && !hasDmHistory && !installation.threadContextEnabled)}
                  onChange={(threadContextEnabled) => void onPolicyPatch({ threadContextEnabled })}
                />
              </div>
            </SettingRow>

            <SettingRow
              title={
                <span className="flex items-center gap-2">
                  <span>File import</span>
                  {!hasFileScope && <Badge tone="warning">Scope missing</Badge>}
                </span>
              }
              description={
                hasFileScope ? (
                  <PhoneText phone="Attach Slack files you pick.">
                    Allow importing explicitly selected Slack files as task attachments.
                  </PhoneText>
                ) : (
                  <PhoneText phone="Needs files:read.">Requires files:read. Reauthorize Slack with files:read to enable.</PhoneText>
                )
              }
            >
              <div className="flex items-center gap-2">
                {!hasFileScope && enabled && (
                  <Button size="sm" onClick={() => void onReauthorize([...new Set([...selectedScopes, 'files:read'])])}>
                    Grant scope
                  </Button>
                )}
                <Toggle
                  label="Allow file import"
                  checked={installation.fileImportEnabled}
                  disabled={!enabled || updatePolicy.isPending || (!hasFileScope && !installation.fileImportEnabled)}
                  onChange={(fileImportEnabled) => void onPolicyPatch({ fileImportEnabled })}
                />
              </div>
            </SettingRow>

            <SettingRow
              title={<PhoneText phone="Only allowed users">Restrict to allowlisted Slack users</PhoneText>}
              description={
                <PhoneText phone="Only these Slack user IDs may use Lunal.">
                  When enabled, only the Slack user IDs listed below may invoke Lunal.
                </PhoneText>
              }
              top
            >
              <div className="flex flex-col items-end gap-2 max-sm:contents">
                <Toggle
                  label="Restrict to allowlisted Slack users"
                  checked={installation.restrictToAllowedUsers}
                  disabled={!enabled || updatePolicy.isPending}
                  onChange={(restrictToAllowedUsers) => void onPolicyPatch({ restrictToAllowedUsers })}
                />
                {installation.restrictToAllowedUsers && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 max-sm:w-full max-sm:flex-nowrap">
                    <input
                      value={allowlistDraft}
                      onChange={(event) => setAllowlistDraft(event.target.value)}
                      placeholder="U01234567, U09876543"
                      aria-label="Allowed Slack user IDs"
                      className="h-9 w-56 max-sm:h-10 max-sm:min-w-0 max-sm:flex-1 rounded-[8px] bg-wash px-3 font-mono text-[12.5px] text-foreground shadow-[inset_0_0_0_var(--hairline)_var(--border)] outline-none"
                    />
                    <Button size="sm" onClick={() => void onSaveAllowlist()} disabled={!enabled || updatePolicy.isPending}>
                      Save
                    </Button>
                  </div>
                )}
              </div>
            </SettingRow>
          </div>

          {/* Channels */}
          <div className={cx(rowsClass, 'mt-3')}>
            <div className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-medium tracking-[-0.01em]">Channels</h3>
                  <p className="text-[12.5px] text-fg-muted">
                    <PhoneText phone="Channels Lunal is invited to and may work in.">
                      Only invited, non-Slack-Connect channels enabled here may trigger Lunal.
                    </PhoneText>
                  </p>
                </div>
                {enabled && isActive && (
                  <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
                    <select
                      aria-label="Select channel to enable"
                      value={unconfiguredChannels.some((channel) => channel.id === newChannelId) ? newChannelId : ''}
                      onChange={(event) => setNewChannelId(event.target.value)}
                      className="h-8 max-w-[200px] max-sm:h-10 max-sm:w-full max-sm:max-w-none rounded-[8px] bg-wash px-2.5 text-[12.5px] text-foreground shadow-[inset_0_0_0_var(--hairline)_var(--border)] outline-none"
                    >
                      <option value="">Choose invited channel…</option>
                      {unconfiguredChannels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          #{ch.name ?? ch.id} ({ch.id})
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label="Slack channel ID"
                      placeholder="Or enter channel ID"
                      value={newChannelId}
                      onChange={(event) => setNewChannelId(event.target.value)}
                      className="h-8 w-40 max-sm:h-10 max-sm:flex-1 rounded-[8px] bg-wash px-2.5 text-[12.5px]"
                    />
                    <Button
                      size="sm"
                      icon={<IconAdd />}
                      disabled={!newChannelId.trim() || upsertChannel.isPending}
                      onClick={() => void onAddChannel()}
                    >
                      Enable
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {channelRules.length === 0 ? (
              <p className="py-4 text-[13px] text-fg-subtle">
                No channels enabled yet. Invite Lunal to a workspace channel, then enable it above.
              </p>
            ) : (
              channelRules.map((rule) => (
                <div key={rule.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-44 flex-1">
                    <p className="truncate text-[13.5px] font-medium">#{rule.channelName ?? rule.slackChannelId}</p>
                    <p className="font-mono text-[11.5px] text-fg-subtle">{rule.slackChannelId}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[12.5px] text-fg-muted">
                      <span>Enabled</span>
                      <Toggle
                        label={`Enable ${rule.channelName ?? rule.slackChannelId}`}
                        checked={rule.enabled}
                        disabled={!enabled}
                        onChange={(next) => void onToggleChannel(rule, { enabled: next })}
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-[12.5px] text-fg-muted">
                      <span>Steering</span>
                      <Toggle
                        label={`Allow steering in ${rule.channelName ?? rule.slackChannelId}`}
                        checked={rule.allowSteering}
                        disabled={!enabled}
                        onChange={(next) => void onToggleChannel(rule, { allowSteering: next })}
                      />
                    </label>
                    <IconButton label="Remove channel rule" onClick={() => void onDeleteChannel(rule)} disabled={!enabled}>
                      <IconDelete />
                    </IconButton>
                  </div>
                  <ChannelPolicyFields
                    rule={rule}
                    environments={envs.data ?? []}
                    agents={agentCredentials}
                    disabled={!enabled || !isActive || upsertChannel.isPending}
                    onSave={(patch) => onToggleChannel(rule, patch, 'Channel settings saved')}
                  />
                </div>
              ))
            )}
          </div>

          {/* Integration admins */}
          <div className={cx(rowsClass, 'mt-3')}>
            <div className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-medium tracking-[-0.01em]">Integration admins</h3>
                  <p className="text-[12.5px] text-fg-muted">
                    <PhoneText phone="Only linked members can be admins.">
                      Only actively linked members can be granted admin ownership.
                    </PhoneText>
                  </p>
                </div>
                {enabled && (
                  <div className="flex items-center gap-2 max-sm:w-full">
                    <input
                      value={newAdminUserId}
                      onChange={(event) => setNewAdminUserId(event.target.value)}
                      placeholder="Lunal user ID"
                      aria-label="Linked Lunal user ID"
                      className="h-8 w-44 max-sm:h-10 max-sm:min-w-0 max-sm:flex-1 rounded-[8px] bg-wash px-2.5 font-mono text-[12px] text-foreground shadow-[inset_0_0_0_var(--hairline)_var(--border)] outline-none"
                    />
                    <Button
                      size="sm"
                      icon={<IconAdd />}
                      disabled={!newAdminUserId.trim() || grantAdmin.isPending}
                      onClick={() => void onGrantAdmin()}
                    >
                      Add
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {(admins.data ?? []).map((admin) => (
              <div key={admin.userId} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">{admin.slackDisplayName ?? admin.slackUsername ?? admin.userId}</p>
                  <p className="font-mono text-[11.5px] text-fg-subtle">
                    {admin.userId}
                    {admin.slackUserId ? ` · ${admin.slackUserId}` : ''}
                  </p>
                </div>
                <IconButton
                  label="Remove admin"
                  disabled={!enabled || (admins.data?.length ?? 0) <= 1}
                  onClick={() => void onRemoveAdmin(admin.userId)}
                >
                  <IconDelete />
                </IconButton>
              </div>
            ))}
          </div>
        </SettingsSection>
      )}
    </div>
  )
}

/** The Slack integration settings page. */
export default function SlackSettings() {
  const overview = useSlackOverview()
  const startInstall = useStartSlackInstall()
  const data = overview.data

  const onInstall = async () => {
    try {
      const result = await startInstall.mutateAsync({})
      window.location.assign(result.authorizeUrl)
    } catch (error) {
      toast.error("Couldn't start Slack installation", { description: apiErrorMessage(error) })
    }
  }

  return (
    <SettingsFrame
      title="Slack"
      description={
        <span className="flex flex-wrap items-center gap-1.5">
          <Link to="/settings/integrations" className="text-fg-muted hover:text-foreground">
            Integrations
          </Link>
          <IconChevronRight className="size-3.5 text-fg-faint" />
          <span>Slack</span>
        </span>
      }
    >
      {overview.isLoading ? (
        <Loading className="py-12" />
      ) : overview.isError || !data ? (
        <div className={cx(rowsClass, 'mt-8')}>
          <p className="py-4 text-[13px] text-danger">{apiErrorMessage(overview.error, "Couldn't load Slack settings.")}</p>
        </div>
      ) : (
        <>
          {!data.enabled && (
            <div className={cx(rowsClass, 'mt-8')}>
              <SettingRow
                title="Slack integration disabled"
                description={
                  data.configured
                    ? 'Slack credentials are configured, but SLACK_ENABLED is turned off on this server.'
                    : 'This server does not have Slack configured yet. Set SLACK_ENABLED and the Slack app credentials to enable it.'
                }
              >
                <Badge className={quiet}>Disabled</Badge>
              </SettingRow>
            </div>
          )}

          {data.enabled && (
            <SettingsSection
              title="Install workspace"
              description={
                <PhoneText phone="Run tasks from your Slack workspace.">
                  Connect a Slack workspace to let members link their accounts and run tasks with explicit policies.
                </PhoneText>
              }
            >
              <div className={rowsClass}>
                <SettingRow
                  title="Add Lunal to a Slack workspace"
                  description={
                    <PhoneText phone="You become its admin. Your keys stay private.">
                      Installing registers you as the workspace integration admin and never shares your personal credentials.
                    </PhoneText>
                  }
                >
                  <Button onClick={() => void onInstall()} loading={startInstall.isPending}>
                    Install to Slack
                  </Button>
                </SettingRow>
              </div>
            </SettingsSection>
          )}

          {data.installations.map((summary) => (
            <WorkspaceCard key={summary.installation.id} summary={summary} enabled={data.enabled} />
          ))}
        </>
      )}
    </SettingsFrame>
  )
}
