import AccountSection from '@/components/settings/AccountSection'
import EditorSetting from '@/components/settings/EditorSetting'
import { desktop } from '@/lib/desktop'
import { SettingsFrame } from '@/components/settings/SettingsFrame'
import SoundSettings from '@/components/settings/SoundSettings'
import { BranchSettings, TaskDefaults } from '@/components/settings/settingsParts'
import { EmptyState } from '@/components/ui/Card'
import SaveBar from '@/components/ui/SaveBar'
import { Loading } from '@/components/ui/Spinner'
import { useSettings } from '@/hooks/useSettings'
import { useSettingsDraft } from '@/hooks/useSettingsDraft'

export default function GeneralSettings() {
  const settings = useSettings()
  const draft = useSettingsDraft(settings.data)
  return (
    <SettingsFrame title="General" description="How Lunal starts your tasks." bar={<SaveBar {...draft.bar} />}>
      {settings.isLoading ? (
        <Loading className="py-24" />
      ) : settings.isError || !settings.data || !draft.settings ? (
        <EmptyState title="Couldn't load settings" description="Refresh the page to try again." />
      ) : (
        <>
          <TaskDefaults settings={draft.settings} saved={settings.data} onChange={draft.change} />
          <BranchSettings settings={draft.settings} onChange={draft.change} />
        </>
      )}
      {desktop && <EditorSetting />}
      <SoundSettings />
      <AccountSection />
    </SettingsFrame>
  )
}
