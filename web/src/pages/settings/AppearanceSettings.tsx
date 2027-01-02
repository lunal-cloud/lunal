import { computer, desktop } from '@/lib/desktop'
import { cardClass, rowsClass, SettingRow, SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import { BackgroundSettings } from '@/components/settings/settingsParts'
import SwatchPicker from '@/components/settings/SwatchPicker'
import { ModePicker, SidebarThreadsPicker, ThemeGallery } from '@/components/settings/ThemePickers'
import { DOT_COLORS } from '@/lib/background'
import PhoneText from '@/components/ui/PhoneText'
import { setBrand, useBrand } from '@/lib/colorTheme'

export default function AppearanceSettings() {
  const brand = useBrand()
  return (
    <SettingsFrame title="Appearance" description={desktop ? `How Lunal looks on this ${computer}.` : 'How Lunal looks in this browser.'}>
      <SettingsSection>
        <div className={rowsClass}>
          <SettingRow
            top
            title="Mode"
            description={<PhoneText phone="Light, dark, or your system’s.">Light, dark, or whichever your system uses.</PhoneText>}
          >
            <ModePicker />
          </SettingRow>
          <SettingRow title="Brand color" description="Your messages, and what's chosen.">
            <SwatchPicker label="Brand color" colors={DOT_COLORS} value={brand} onChange={setBrand} />
          </SettingRow>
        </div>
      </SettingsSection>
      <SettingsSection title="Theme" description="The colors, for light and dark.">
        <div className={`${cardClass} p-4`}>
          <ThemeGallery />
        </div>
      </SettingsSection>
      <SettingsSection title="Sidebar">
        <div className={rowsClass}>
          <SettingRow
            top
            title="Threads"
            description={
              <PhoneText phone="Newest first, or by environment.">One list with the newest first, or grouped by environment.</PhoneText>
            }
          >
            <SidebarThreadsPicker />
          </SettingRow>
        </div>
      </SettingsSection>
      <SettingsSection title="New task page">
        <div className={rowsClass}>
          <BackgroundSettings />
        </div>
      </SettingsSection>
    </SettingsFrame>
  )
}
