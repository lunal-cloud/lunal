import { rowsClass, SettingRow, SettingsSection } from '@/components/settings/SettingsFrame'
import Segmented from '@/components/ui/Segmented'
import { setAgentSounds, useAgentSoundsOn } from '@/lib/agentSounds'
import { ting } from '@/lib/ting'

/** Whether agents make a sound. Kept in this browser, so it changes at once, without the page's Save. */
export default function SoundSettings() {
  const on = useAgentSoundsOn()
  const change = (next: boolean) => {
    if (next === on) return
    setAgentSounds(next)
    // Heard as it's turned on.
    if (next) void ting(1).catch(() => {})
  }
  return (
    <SettingsSection title="Sounds">
      <div className={rowsClass}>
        <SettingRow title="Agent sounds" description="One ting when an agent is done, two when it needs your input. In this browser.">
          <Segmented
            label="Agent sounds"
            value={on ? 'on' : 'off'}
            onChange={(value) => change(value === 'on')}
            options={[
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </SettingRow>
      </div>
    </SettingsSection>
  )
}
