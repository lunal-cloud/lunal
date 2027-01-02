import { useMemo, useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
// Not in the Jiggicons this project has (both are in the paid set).
import { LuKeyboard as IconKeyboard, LuUser as IconUser } from 'react-icons/lu'
import {
  IconArrowRight,
  IconBot,
  IconCube,
  IconLayers,
  IconPanelLeftClose,
  IconPlan,
  IconPlug,
  IconSearch,
  IconSettings,
  IconSun,
} from '@/icons'
import { IconButton } from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import { UserRow } from '@/components/layout/Sidebar'
import { useShortcutHint } from '@/lib/shortcuts/store'

/** The settings pages, in groups, with words a search finds each by. */
export const SETTINGS_PAGES = [
  {
    group: null,
    to: '/settings',
    label: 'General',
    icon: IconSettings,
    keywords: 'defaults new task harness model effort sounds notifications',
  },
  {
    group: null,
    to: '/settings/account',
    label: 'Account',
    icon: IconUser,
    keywords: 'profile name picture photo avatar email password sign in delete account',
  },
  {
    group: null,
    to: '/settings/appearance',
    label: 'Appearance',
    icon: IconSun,
    keywords: 'theme dark light background dots color sidebar threads list group',
  },
  {
    group: null,
    to: '/settings/keyboard',
    label: 'Keyboard shortcuts',
    icon: IconKeyboard,
    keywords: 'keys hotkeys keybindings shortcuts command palette',
  },
  {
    group: null,
    to: '/settings/plan',
    label: 'Plan',
    icon: IconPlan,
    keywords: 'billing payment license self-host price receipt invoice polar tiun student school free',
  },
  {
    group: null,
    to: '/settings/environments',
    label: 'Environments',
    icon: IconLayers,
    keywords: 'repos setup script env vars machine snapshot',
  },
  {
    group: 'Connections',
    to: '/settings/agents',
    label: 'Agents',
    icon: IconBot,
    keywords: 'keys api subscription login claude codex opencode gemini',
  },
  {
    group: 'Connections',
    to: '/settings/sandboxes',
    label: 'Sandboxes',
    icon: IconCube,
    keywords: 'vm provider e2b daytona modal vercel pause idle delete running',
  },
  {
    group: 'Connections',
    to: '/settings/integrations',
    label: 'Integrations',
    icon: IconPlug,
    keywords: 'github repos pull requests slack workspace channels',
  },
] as const

const rowClass = ({ isActive }: { isActive: boolean }) =>
  cx(
    'flex h-8 items-center gap-2.5 rounded-[6px] px-2.5 text-[13.5px] font-medium transition-[background-color,box-shadow,color] duration-150 [&>svg]:size-4 [&>svg]:shrink-0',
    isActive
      ? 'bg-surface text-foreground shadow-card dark:bg-primary [&>svg]:text-foreground'
      : 'text-fg-muted hover:bg-wash hover:text-foreground [&>svg]:text-fg-subtle',
  )

/** The sidebar while in settings: back out, a search, and the settings pages. */
export default function SettingsSidebar({
  backTo,
  onCollapse,
  onNavigate,
}: {
  backTo: string
  onCollapse?: () => void
  onNavigate?: () => void
}) {
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const sidebarHint = useShortcutHint('sidebar.toggle')
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return SETTINGS_PAGES.filter((page) =>
      words.every((word) => `${page.label} ${page.group ?? ''} ${page.keywords}`.toLowerCase().includes(word)),
    )
  }, [query])
  const groups = [...new Set(shown.map((page) => page.group))]

  return (
    <div className="flex h-full flex-col">
      <div data-titlebar className="flex h-12 shrink-0 items-center pr-2 pl-2 md:mt-2 window-buttons:pl-[calc(var(--window-buttons)+32px)]">
        <Link
          to={backTo}
          onClick={onNavigate}
          aria-label="Back"
          title="Back"
          className="flex size-7 shrink-0 items-center justify-center rounded-[6px] text-fg-muted transition-colors hover:bg-wash-strong hover:text-foreground"
        >
          <IconArrowRight className="size-4 rotate-180" />
        </Link>
        <h1 className="ml-2.5 text-[15px] font-semibold tracking-[-0.015em]">Settings</h1>
        <span className="flex-1" />
        {onCollapse && (
          <IconButton label="Hide sidebar" shortcut={sidebarHint} onClick={onCollapse} className="md:window-buttons:hidden">
            <IconPanelLeftClose />
          </IconButton>
        )}
      </div>

      <div className="px-2 pt-2">
        <label className="flex h-8 items-center gap-2 rounded-[6px] bg-wash px-2.5 text-fg-subtle shadow-[inset_0_0_0_var(--hairline)_var(--border)] focus-within:shadow-control-focus">
          <IconSearch className="size-4 shrink-0" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && shown[0]) {
                navigate(shown[0].to)
                setQuery('')
                onNavigate?.()
              }
              if (event.key === 'Escape') setQuery('')
            }}
            placeholder="Search settings"
            aria-label="Search settings"
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-foreground outline-none placeholder:text-fg-subtle"
          />
        </label>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-4" onClick={onNavigate}>
        {shown.length === 0 && <p className="px-2.5 py-1 text-[12.5px] text-fg-faint">No settings match.</p>}
        {groups.map((group) => (
          <div key={group ?? 'top'} className={cx('flex flex-col gap-0.5', group && 'mt-5')}>
            {group && <h2 className="px-2.5 pb-1 text-[12px] font-medium text-fg-subtle">{group}</h2>}
            {shown
              .filter((page) => page.group === group)
              .map((page) => (
                <NavLink key={page.to} to={page.to} end={page.to === '/settings'} className={rowClass}>
                  <page.icon /> {page.label}
                </NavLink>
              ))}
          </div>
        ))}
      </nav>

      <UserRow />
    </div>
  )
}
