import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import ConnectProviderDialog from '@/components/providers/ConnectProviderDialog'
import { ConnectorSection, SandboxList, type DialogState } from '@/components/providers/Connectors'
import { rowsClass, SettingRow, SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import { DurationSetting } from '@/components/settings/settingsParts'
import { EmptyState } from '@/components/ui/Card'
import SaveBar from '@/components/ui/SaveBar'
import Segmented from '@/components/ui/Segmented'
import { Loading } from '@/components/ui/Spinner'
import { useActiveSandboxes, useCredentials, useProviderCatalog, useSandboxSync, type ProviderInfo } from '@/hooks/useProviders'
import { useSettings } from '@/hooks/useSettings'
import PhoneText from '@/components/ui/PhoneText'
import { useSettingsDraft } from '@/hooks/useSettingsDraft'

export default function SandboxesSettings() {
  const providers = useProviderCatalog()
  const credentials = useCredentials()
  const sandboxes = useActiveSandboxes()
  const sync = useSandboxSync()
  const settings = useSettings()
  const draft = useSettingsDraft(settings.data)
  const [dialog, setDialog] = useState<DialogState>(null)
  const keys = (credentials.data ?? []).filter((c) => c.kind === 'SANDBOX')
  const providersById = new Map<string, ProviderInfo>((providers.data ?? []).map((p) => [p.id, p]))
  const data = settings.data
  // Providers or settings, kept in the URL so a link (or a reload) opens the same one.
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'settings' ? 'settings' : 'providers'

  return (
    <SettingsFrame
      title="Sandboxes"
      description={
        <PhoneText phone="Where agents run, billed to your own account.">
          Where agents run. Sandboxes bill to your own provider account.
        </PhoneText>
      }
      bar={<SaveBar {...draft.bar} />}
    >
      <Segmented
        label="Sandboxes"
        role="tablist"
        fill
        className="mt-8"
        value={tab}
        onChange={(next) => setParams(next === 'settings' ? { tab: 'settings' } : {}, { replace: true })}
        options={[
          { value: 'providers', label: 'Providers' },
          { value: 'settings', label: 'Settings' },
        ]}
      />
      {tab === 'providers' &&
        (providers.isLoading || credentials.isLoading ? (
          <Loading className="py-24" />
        ) : providers.isError || credentials.isError ? (
          <EmptyState title="Couldn't load sandboxes" description="Refresh the page to try again." />
        ) : (
          <>
            <SettingsSection className="mt-6!">
              <ConnectorSection
                kind="SANDBOX"
                catalog={providers.data!}
                credentials={keys}
                sandboxes={sandboxes.data ?? []}
                onOpen={setDialog}
              />
            </SettingsSection>
          </>
        ))}

      {tab === 'settings' && (
        <SandboxList
          sandboxes={sandboxes.data ?? []}
          credentials={keys}
          providersById={providersById}
          checking={sync.isFetching}
          onCheck={() => void sync.refetch()}
          className="mt-6!"
        />
      )}
      {tab === 'settings' && data && draft.settings && (
        <SettingsSection
          title="When idle"
          description="Paused sandboxes stop billing for compute."
          className={sandboxes.data?.length ? 'mt-10' : 'mt-6!'}
        >
          <div className={rowsClass}>
            <DurationSetting
              settings={draft.settings}
              saved={data}
              onChange={draft.change}
              setting="sandboxIdleMinutes"
              unit="min"
              presets={[5, 10, 15, 30, 60]}
              title="Pause when idle"
              description={
                <PhoneText phone="After this long with no activity. It resumes when you come back to it.">
                  {data.snapshotsEnabled
                    ? "A task's sandbox pauses after this long with no agent, terminal or file activity. It resumes on its own when you send a message or open the terminal, files or git, with your files where you left them. On providers that can't pause, your work is saved and the sandbox shut down instead, and the same things bring it back."
                    : "A task's sandbox pauses after this long with no agent, terminal or file activity. It resumes on its own when you send the agent a message or open the terminal, with your files where you left them."}
                </PhoneText>
              }
            />
            <DurationSetting
              settings={draft.settings}
              saved={data}
              onChange={draft.change}
              setting="sandboxDeleteDays"
              unit="days"
              presets={[1, 3, 7, 14, 30]}
              title="Delete when unused"
              description={
                <PhoneText
                  phone={
                    data.snapshotsEnabled
                      ? 'After this many days without use. Your work is saved first, and comes back in a fresh sandbox.'
                      : 'After this many days without use. Changes that weren’t pushed are lost.'
                  }
                >
                  {data.snapshotsEnabled
                    ? "A paused sandbox is deleted after this many days without use. Your files, changes, terminals and the agent's conversation are saved first, and using the task again brings them back in a fresh sandbox. Dependencies are installed again."
                    : "A paused sandbox is deleted after this many days without use. The task stays: your next message starts a fresh sandbox and clones the repo again. Changes the agent made that weren't pushed are lost."}
                </PhoneText>
              }
            />
          </div>
        </SettingsSection>
      )}

      {tab === 'settings' && draft.settings && (
        <SettingsSection title="Faster starts" description="On your own provider account, for a few minutes at a time." className="mt-10">
          <div className={rowsClass}>
            <SettingRow
              title="Get ready ahead"
              description={
                <PhoneText phone="Starts or wakes a task’s sandbox while you type, and saves each environment once it’s set up.">
                  Starts a new task's sandbox while you're still typing it, and lets it go after 5 minutes if you don't send it. Typing in a
                  task you have wakes its sandbox and starts its agent, and opening its desktop page gets the desktop ready. Environments
                  with a setup script are saved once they're set up, where the provider can, so new tasks start with everything installed.
                </PhoneText>
              }
            >
              <Segmented<'on' | 'off'>
                label="Get ready ahead"
                fill
                size="sm"
                value={draft.settings.prepareAhead ? 'on' : 'off'}
                onChange={(value) => draft.change({ prepareAhead: value === 'on' })}
                options={[
                  { value: 'on', label: 'On' },
                  { value: 'off', label: 'Off' },
                ]}
              />
            </SettingRow>
          </div>
        </SettingsSection>
      )}

      <ConnectProviderDialog
        provider={dialog?.connector ?? null}
        kind="SANDBOX"
        credential={dialog?.credential}
        onClose={() => setDialog(null)}
      />
    </SettingsFrame>
  )
}
