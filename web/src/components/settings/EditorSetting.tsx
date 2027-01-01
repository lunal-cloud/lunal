import { IconChevronDown } from '@/icons'
import { rowClass, rowsClass, rowTextClass, SettingsSection } from '@/components/settings/SettingsFrame'
import { EditorIcon, EditorItems } from '@/components/tasks/EditorItems'
import { buttonClass } from '@/components/ui/classes'
import Menu from '@/components/ui/Menu'
import { computer } from '@/lib/desktop'
import { useEditors } from '@/lib/openWith'

/** The desktop app: the editor files open in. */
export default function EditorSetting() {
  const { current } = useEditors()
  return (
    <SettingsSection
      id="editor"
      title="Editor"
      description={`Files open in an app on this ${computer}. What you save there goes back to the task.`}
    >
      <div className={rowsClass}>
        <div className={rowClass}>
          <div className={rowTextClass}>
            <h3 className="text-sm font-medium tracking-[-0.01em]">Open files with</h3>
          </div>
          <Menu
            width="w-52"
            trigger={(props) => (
              <button type="button" {...props} className={buttonClass({ size: 'sm' })}>
                <EditorIcon editor={current} />
                {current?.name ?? 'Choose'}
                <IconChevronDown className="size-3.5!" />
              </button>
            )}
          >
            <EditorItems />
          </Menu>
        </div>
      </div>
    </SettingsSection>
  )
}
