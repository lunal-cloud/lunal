import { router, usePathname } from 'expo-router'
import { useState } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { Row, Section } from '@/components/Card'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import LoadFailed from '@/components/LoadFailed'
import { LogoTile } from '@/components/Logo'
import { SkeletonRows } from '@/components/Motion'
import Page from '@/components/Page'
import { PickRow } from '@/components/PickField'
import SaveBar, { SAVE_BAR } from '@/components/SaveBar'
import Segmented from '@/components/Segmented'
import Connectors from '@/components/setup/Connectors'
import { promptText, showActions } from '@/components/Sheet'
import {
  type Credential,
  type ListedSandbox,
  type ProviderInfo,
  type SandboxStatus,
  tasklessLabel,
  useActiveSandboxes,
  useCredentials,
  useDestroySandbox,
  useProviderCatalog,
  useSandboxSync,
} from '@/hooks/useProviders'
import { useRefresh } from '@/hooks/useRefresh'
import { type Settings, useSettings } from '@/hooks/useSettings'
import { apiErrorMessage } from '@/lib/api'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { type SettingsDraft, useSettingsDraft } from '@/lib/settingsDraft'
import { useColors } from '@/lib/theme'
import { shortAge } from '@/lib/time'

/** Sandboxes: the machines tasks run in, who provides them, and when an idle one pauses. */
export default function Sandboxes() {
  const providers = useProviderCatalog()
  const credentials = useCredentials()
  const sandboxes = useActiveSandboxes()
  const sync = useSandboxSync()
  const settings = useSettings()
  const draft = useSettingsDraft(settings.data)
  const refresh = useRefresh(credentials.refetch, sync.refetch)
  const [tab, setTab] = useState<'providers' | 'running'>('providers')

  const failed = (!providers.data && providers.error) || (!credentials.data && credentials.error)
  if (failed) {
    return (
      <LoadFailed
        title="Couldn't load sandboxes"
        error={failed}
        retrying={providers.isFetching || credentials.isFetching}
        onRetry={() => void Promise.all([providers.refetch(), credentials.refetch()])}
      />
    )
  }
  const list = sandboxes.data ?? []
  return (
    <View style={{ flex: 1 }}>
      <Page refreshControl={refresh} bottom={draft.bar.open ? SAVE_BAR : 0}>
        <Segmented
          label="Sandboxes"
          value={tab}
          options={[
            { value: 'providers', label: 'Providers' },
            { value: 'running', label: 'Sandbox' },
          ]}
          onChange={setTab}
        />
        {!providers.data || !credentials.data ? (
          <SkeletonRows />
        ) : tab === 'providers' ? (
          <Connectors kind="SANDBOX" catalog={providers.data} credentials={credentials.data} sandboxes={list} />
        ) : (
          <>
            <Running sandboxes={list} credentials={credentials.data} providers={providers.data} checking={sync.isFetching} />
            {settings.data && draft.settings && <Idle settings={draft.settings} saved={settings.data} onChange={draft.change} />}
            {draft.settings && (
              <Section title="Faster starts" footer="It uses your own provider account, for a few minutes at a time.">
                <PickRow
                  first
                  label="Get ready ahead"
                  line="Starts a sandbox while you type a new task, and lets it go if you don’t send it. Wakes a task’s sandbox while you type in it, and gets its desktop ready when you open that page. Saves each environment once it’s set up."
                  value={draft.settings.prepareAhead ? 'on' : 'off'}
                  options={[
                    { id: 'on', label: 'On' },
                    { id: 'off', label: 'Off' },
                  ]}
                  onChange={(id) => draft.change({ prepareAhead: id === 'on' })}
                />
              </Section>
            )}
          </>
        )}
      </Page>
      <SaveBar {...draft.bar} />
    </View>
  )
}

const STATES: Record<SandboxStatus, { label: string; order: number }> = {
  STARTING: { label: 'Starting', order: 0 },
  RUNNING: { label: 'Running', order: 1 },
  STOPPED: { label: 'Paused', order: 2 },
  ERROR: { label: 'Failed', order: 3 },
  TERMINATED: { label: 'Ended', order: 4 },
}

function Running({
  sandboxes,
  credentials,
  providers,
  checking,
}: {
  sandboxes: ListedSandbox[]
  credentials: Credential[]
  providers: ProviderInfo[]
  checking: boolean
}) {
  const c = useColors()
  const destroy = useDestroySandbox()
  const nameOf = (id: string) => providers.find((provider) => provider.id === id)?.name ?? id
  /** The key's label, where its provider has several. */
  const keyOf = (sandbox: ListedSandbox) => {
    const keys = credentials.filter((key) => key.provider === sandbox.provider)
    return keys.length > 1 ? keys.find((key) => key.id === sandbox.credentialId)?.label : undefined
  }
  const dot: Record<SandboxStatus, string> = {
    STARTING: c.info,
    RUNNING: c.success,
    STOPPED: c.fgFaint,
    ERROR: c.danger,
    TERMINATED: c.fgFaint,
  }
  const terminate = async (sandbox: ListedSandbox) => {
    const stays = sandbox.task ? ' The task stays: your next message starts a new sandbox.' : ''
    if (
      !(await confirmDestructive(
        'Terminate this sandbox?',
        `It's deleted from ${nameOf(sandbox.provider)}, with any changes that weren't pushed.${stays}`,
        'Terminate',
      ))
    )
      return
    destroy.mutate(sandbox.id, {
      onError: (error) => {
        haptics.error()
        notify("Couldn't terminate the sandbox", apiErrorMessage(error))
      },
    })
  }

  // Opened from Settings it's over the drawer, where the task is: back to that, not another one on top.
  const pushed = usePathname().startsWith('/settings/')
  const open = (sandbox: ListedSandbox) => {
    if (!sandbox.task) return
    const task = { pathname: '/tasks/[id]', params: { id: sandbox.task.id } } as const
    if (pushed) router.dismissTo(task)
    else router.navigate(task)
  }
  const options = (sandbox: ListedSandbox) =>
    showActions(sandbox.task?.title ?? `${nameOf(sandbox.provider)} sandbox`, [
      ...(sandbox.task
        ? [{ label: 'Open task', icon: <Icon ios="bubble.left" md="chat_bubble" color={c.fgMuted} />, onPress: () => open(sandbox) }]
        : []),
      {
        label: 'Terminate',
        icon: <Icon ios="trash" md="delete" color={c.danger} />,
        destructive: true,
        separated: !!sandbox.task,
        onPress: () => void terminate(sandbox),
      },
    ])

  const sorted = [...sandboxes].sort(
    (a, b) => STATES[a.status].order - STATES[b.status].order || b.lastActiveAt.localeCompare(a.lastActiveAt),
  )
  return (
    <Section
      title="Your sandboxes"
      footer={sorted.length ? 'Ones you delete at the provider leave this list too.' : undefined}
      action={checking ? <ActivityIndicator size="small" color={c.fgSubtle} /> : undefined}
    >
      {!sorted.length && <Row first title="None right now" line="A task starts one with its first message." />}
      {sorted.map((sandbox, i) => {
        const age = shortAge(sandbox.lastActiveAt)
        return (
          <Row
            key={sandbox.id}
            first={i === 0}
            title={sandbox.task?.title ?? tasklessLabel(sandbox)}
            line={[
              STATES[sandbox.status].label,
              keyOf(sandbox) ?? nameOf(sandbox.provider),
              age === 'now' ? 'just now' : `${age} ago`,
            ].join(' · ')}
            lines={1}
            tile={
              <View>
                <LogoTile id={sandbox.provider} name={nameOf(sandbox.provider)} />
                <View style={[styles.dot, { backgroundColor: dot[sandbox.status], borderColor: c.surface }]} />
              </View>
            }
            chevron={false}
            action={
              <IconButton
                label={`${sandbox.task?.title ?? 'Sandbox'} options`}
                ios="ellipsis"
                md="more_horiz"
                onPress={() => options(sandbox)}
              />
            }
            onPress={() => (sandbox.task ? open(sandbox) : options(sandbox))}
            onLongPress={() => {
              haptics.press()
              options(sandbox)
            }}
          />
        )
      })}
    </Section>
  )
}

/** When an unused sandbox pauses, and when a paused one is deleted. */
function Idle({ settings, saved, onChange }: { settings: Settings; saved: Settings; onChange: (draft: SettingsDraft) => void }) {
  return (
    <Section
      title="When idle"
      footer={`Paused sandboxes stop billing for compute.${saved.snapshotsEnabled ? ' Where a provider can’t pause, your work is saved and the sandbox shut down instead.' : ''}`}
    >
      <Duration
        first
        label="Pause after"
        line="With no agent, terminal or file activity. Your files stay, and it resumes when you use the task."
        unit="minute"
        presets={[5, 10, 15, 30, 60]}
        value={settings.sandboxIdleMinutes}
        limits={saved.limits.sandboxIdleMinutes}
        onChange={(sandboxIdleMinutes) => onChange({ sandboxIdleMinutes })}
      />
      <Duration
        label="Delete after"
        line={
          saved.snapshotsEnabled
            ? 'Without use. Your work is saved first, and comes back when you use the task.'
            : 'Without use. The task stays, but changes that weren’t pushed are lost.'
        }
        unit="day"
        presets={[1, 3, 7, 14, 30]}
        value={settings.sandboxDeleteDays}
        limits={saved.limits.sandboxDeleteDays}
        onChange={(sandboxDeleteDays) => onChange({ sandboxDeleteDays })}
      />
    </Section>
  )
}

/** A length of time: the usual ones in a sheet, or another typed in. */
function Duration({
  label,
  line,
  unit,
  presets,
  value,
  limits: { min, max },
  first,
  onChange,
}: {
  label: string
  line: string
  unit: 'minute' | 'day'
  presets: number[]
  value: number
  limits: { min: number; max: number }
  first?: boolean
  onChange: (value: number) => void
}) {
  const c = useColors()
  const range = `${min} to ${max} ${unit}s`
  const other = async () => {
    const typed = await promptText(label, String(value), 'Set', { label: range, numeric: true })
    if (typed === null) return
    const next = Number(typed.trim() || NaN)
    if (Number.isInteger(next) && next >= min && next <= max) onChange(next)
    else notify('That won’t work', `Pick a whole number, ${range}.`)
  }
  // The one it's on is in the list too, if it was typed in.
  const lengths = [...new Set([...presets.filter((preset) => preset >= min && preset <= max), value])].sort((a, b) => a - b)
  return (
    <PickRow
      first={first}
      label={label}
      line={line}
      value={String(value)}
      options={lengths.map((length) => ({ id: String(length), label: `${length} ${unit}${length === 1 ? '' : 's'}` }))}
      onChange={(id) => onChange(Number(id))}
      actions={[{ label: 'Other…', icon: <Icon ios="pencil" md="edit" size={18} color={c.fgMuted} />, onPress: () => void other() }]}
    />
  )
}

const styles = StyleSheet.create({
  dot: { position: 'absolute', right: -3, bottom: -3, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
})
