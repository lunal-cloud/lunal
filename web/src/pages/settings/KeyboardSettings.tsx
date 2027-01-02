import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconMore, IconSearch } from '@/icons'
import { cardClass, SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import Button, { IconButton } from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import Kbd from '@/components/ui/Kbd'
import Menu, { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import Segmented from '@/components/ui/Segmented'
import { useUpdateSettings } from '@/hooks/useSettings'
import { apiErrorMessage } from '@/lib/apiError'
import { AREA_LABELS, AREAS, COMMAND_IDS, COMMANDS, commandInfo, type Area, type CommandId } from '@/lib/shortcuts/commands'
import {
  formatShortcut,
  isBrowserReserved,
  keyNames,
  NOTHING_HELD,
  type HeldKeys,
  isMac,
  normalizeShortcut,
  parseSequence,
  parseShortcut,
  shortcutFromEvent,
  typesText,
} from '@/lib/shortcuts/keys'
import {
  commandsUsing,
  getKeybindingOverrides,
  isCustomized,
  keysClash,
  keysFor,
  setKeybindingOverrides,
  useKeybindingsVersion,
  type KeybindingOverrides,
} from '@/lib/shortcuts/store'
import { readContext, usePreviewKeys } from '@/lib/shortcuts/dispatcher'
import PhoneText from '@/components/ui/PhoneText'
import { toast } from '@/lib/toast'

/** Which key is being recorded: one of a command's keys, or a new one (index null). */
type Editing = { id: CommandId; index: number | null }
/** A recorded key waiting for a yes: it's taken, or the browser keeps it. */
type Pending = Editing & { key: string; taken: CommandId[]; reserved: boolean }

/** The page's sections, by the part of the app a shortcut is for. */
type Section = Area
const SECTIONS = (['app', 'chat', 'editor', 'terminal'] as const).filter((section) => AREAS.includes(section))
const SECTION_TITLES: Record<Section, string> = { app: 'Across the app', chat: 'Chat', editor: 'Editor', terminal: 'Terminal' }

/** The section a command is listed in: the chat's and the editor's own commands, then the rest. */
const sectionOf = (id: CommandId): Section => {
  const info = commandInfo(id)
  if (info.group === 'Chat') return 'chat'
  if (info.group === 'Editor') return 'editor'
  return info.areas.includes('app') ? 'app' : info.areas[0]!
}

/** Where a command's keys work, as short badges: "Everywhere", or each part. */
const areaBadges = (id: CommandId) => {
  const { areas } = commandInfo(id)
  return areas.length === AREAS.length ? ['Everywhere'] : areas.map((area) => AREA_LABELS[area])
}

/** When a command's keys work, in words, beyond where: "in a task", "not while typing". */
const whenText = (id: CommandId) => {
  const typing = keysFor(id).some((key) => parseSequence(key)?.some(typesText)) ? 'not while typing' : null
  return [commandInfo(id).note, typing].filter(Boolean).join(' · ')
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => normalizeShortcut(key) === normalizeShortcut(b[index]!))

export default function KeyboardSettings() {
  useKeybindingsVersion()
  const update = useUpdateSettings()
  const [query, setQuery] = useState('')
  const [area, setArea] = useState<Section | 'all'>('all')
  /** With an area chosen, also list the shortcuts from other sections that work there. */
  const [shared, setShared] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  /** The shortcuts just pressed ("command key"), lit up for a moment. Pressing one here shows it, and runs nothing. */
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set())
  const litTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  usePreviewKeys((hits) => {
    setLit(new Set(hits.map((hit) => `${hit.command} ${hit.key}`)))
    clearTimeout(litTimer.current)
    litTimer.current = setTimeout(() => setLit(new Set()), 1200)
    document.querySelector(`[data-command="${hits[0]!.command}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })
  useEffect(() => () => clearTimeout(litTimer.current), [])
  const held = useHeldKeys()

  /** Saves the user's changes: here at once, then to their settings (put back if that fails). */
  const save = (next: KeybindingOverrides) => {
    setKeybindingOverrides(next)
    update.mutate(
      { keybindings: next as Record<string, string[]> },
      { onError: (error) => toast.error("Couldn't save the shortcut", { description: apiErrorMessage(error) }) },
    )
  }
  /** A command's keys set to these, in `next` (keys equal to its defaults count as unchanged). */
  const withKeys = (next: KeybindingOverrides, id: CommandId, keys: string[]) => {
    if (same(keys, COMMANDS[id].keys)) delete next[id]
    else next[id] = keys
  }

  const apply = ({ id, index, key, taken }: Pending) => {
    const next = { ...getKeybindingOverrides() }
    // The keys leave the commands that had them.
    for (const other of taken)
      withKeys(
        next,
        other,
        keysFor(other).filter((k) => !keysClash(k, key)),
      )
    const keys = [...keysFor(id)]
    if (index === null) keys.push(key)
    else keys[index] = key
    withKeys(next, id, [...new Set(keys)])
    save(next)
    setPending(null)
  }

  const recorded = (key: string) => {
    if (!editing) return
    const { id, index } = editing
    setEditing(null)
    if (index !== null && normalizeShortcut(keysFor(id)[index]!) === normalizeShortcut(key)) return
    const next: Pending = { id, index, key, taken: commandsUsing(key, id), reserved: isBrowserReserved(key) }
    if (next.taken.length || next.reserved) setPending(next)
    else apply(next)
  }

  const removeKey = (id: CommandId, index: number) => {
    const next = { ...getKeybindingOverrides() }
    withKeys(
      next,
      id,
      keysFor(id).filter((_, i) => i !== index),
    )
    save(next)
  }
  const reset = (id: CommandId) => {
    const next = { ...getKeybindingOverrides() }
    delete next[id]
    save(next)
  }
  const customized = COMMAND_IDS.filter(isCustomized)

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = (id: CommandId) => {
    const info = commandInfo(id)
    const text = `${info.label} ${SECTION_TITLES[sectionOf(id)]} ${areaBadges(id).join(' ')} ${whenText(id)} ${keysFor(id)
      .map((key) => formatShortcut(key))
      .join(' ')} ${keysFor(id).join(' ')}`
    return words.every((word) => text.toLowerCase().includes(word))
  }
  const shown = COMMAND_IDS.filter(matches)
  const sections = area === 'all' ? SECTIONS : [area]
  /** Shortcuts from other sections that also work in the chosen area. */
  const alsoHere =
    area !== 'all' && area !== 'terminal' && shared
      ? shown.filter((id) => sectionOf(id) !== area && commandInfo(id).areas.includes(area))
      : []

  const row = (id: CommandId) => (
    <CommandRow
      key={id}
      id={id}
      editing={editing?.id === id ? editing.index : undefined}
      lit={lit}
      held={held}
      pending={pending?.id === id ? pending : null}
      onEdit={(index) => {
        setPending(null)
        setEditing({ id, index })
      }}
      onRecorded={recorded}
      onCancel={() => setEditing(null)}
      onRemove={(index) => removeKey(id, index)}
      onRemoveAll={() => {
        const next = { ...getKeybindingOverrides() }
        withKeys(next, id, [])
        save(next)
      }}
      onReset={() => reset(id)}
      onConfirm={() => pending && apply(pending)}
      onDismiss={() => setPending(null)}
    />
  )

  /** A line under each section's title. */
  const SECTION_NOTES: Record<Section, ReactNode> = {
    app: 'Work wherever focus is, unless a row says otherwise.',
    chat: 'For the agent chat and the message box.',
    // A phone doesn't show the marks.
    editor: (
      <PhoneText phone="The editor keeps its own keys.">
        The editor keeps its own keys. Only shortcuts marked Editor or Everywhere work in it.
      </PhoneText>
    ),
    terminal: 'The terminal keeps its keys for the shell. Only these shortcuts work while it has focus.',
  }

  return (
    <SettingsFrame
      title="Keyboard shortcuts"
      description={<PhoneText phone="Tap a shortcut to change it.">Click a shortcut to change it.</PhoneText>}
    >
      {/* Where shortcuts work, as tabs under the header; then the view controls. */}
      <div className="mt-8">
        <Segmented<Section | 'all'>
          label="Where shortcuts work"
          fill
          size="sm"
          value={area}
          onChange={setArea}
          options={[
            { value: 'all', label: 'All' },
            ...SECTIONS.map((value) => ({ value, label: SECTION_TITLES[value], phoneLabel: value === 'app' ? 'App' : undefined })),
          ]}
        />
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <label className={fieldClass('sm', 'flex min-w-48 flex-1 items-center gap-2')}>
          <IconSearch className="size-4 shrink-0 text-fg-subtle" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === 'Escape' && setQuery('')}
            placeholder="Search by name or keys"
            spellCheck={false}
            aria-label="Search shortcuts"
            className="min-w-0 flex-1 bg-transparent outline-none"
          />
        </label>
        {area !== 'all' && area !== 'terminal' && (
          <Button size="sm" variant="ghost" aria-pressed={shared} onClick={() => setShared(!shared)}>
            {shared ? 'Hide shared' : 'Show shared'}
          </Button>
        )}
        {customized.length > 0 && (
          <Button size="sm" onClick={() => save({})}>
            Reset all
          </Button>
        )}
      </div>

      {shown.length === 0 && (
        <div className={cx(cardClass, 'mt-8 flex flex-col items-center px-6 py-10 text-center')}>
          <span className="grid size-10 place-items-center rounded-xl bg-wash text-fg-muted">
            <IconSearch className="size-4.5" />
          </span>
          <p className="mt-3 text-[13.5px] font-medium">No matches</p>
          <p className="mt-1 max-w-sm text-[12.5px] text-fg-muted">No shortcut is named like “{query.trim()}” or uses those keys.</p>
        </div>
      )}
      {shown.length > 0 &&
        sections.map((section) => {
          const ids = shown.filter((id) => sectionOf(id) === section)
          // The terminal has no commands of its own: its filter lists the ones that work there.
          if (section === 'terminal' && area === 'terminal') {
            // Only keys with ⌘/Ctrl/Alt reach Lunal from the terminal: plain ones ("g c") are typed into the shell.
            const here = shown.filter(
              (id) => commandInfo(id).areas.includes('terminal') && keysFor(id).some((key) => !parseSequence(key)?.some(typesText)),
            )
            return here.length ? (
              <SettingsSection key={section} title={SECTION_TITLES[section]} description={SECTION_NOTES[section]} className="first:mt-8">
                <div className={`${cardClass} divide-y divide-border`}>{here.map(row)}</div>
              </SettingsSection>
            ) : null
          }
          if (!ids.length) return null
          return (
            <SettingsSection key={section} title={SECTION_TITLES[section]} description={SECTION_NOTES[section]} className="first:mt-8">
              <div className={`${cardClass} divide-y divide-border`}>{ids.map(row)}</div>
            </SettingsSection>
          )
        })}
      {alsoHere.length > 0 && area !== 'all' && (
        <SettingsSection
          title={`Also in the ${SECTION_TITLES[area].toLowerCase()}`}
          description="Shortcuts from other sections that work here too."
        >
          <div className={`${cardClass} divide-y divide-border`}>{alsoHere.map(row)}</div>
        </SettingsSection>
      )}
    </SettingsFrame>
  )
}

function CommandRow({
  id,
  editing,
  lit,
  held,
  pending,
  onEdit,
  onRecorded,
  onCancel,
  onRemove,
  onRemoveAll,
  onReset,
  onConfirm,
  onDismiss,
}: {
  id: CommandId
  /** The key being recorded: its index, null for a new one, undefined when none is. */
  editing: number | null | undefined
  /** Shortcuts just pressed, as "command key". */
  lit: ReadonlySet<string>
  held: HeldKeys
  pending: Pending | null
  onEdit: (index: number | null) => void
  onRecorded: (key: string) => void
  onCancel: () => void
  onRemove: (index: number) => void
  onRemoveAll: () => void
  onReset: () => void
  onConfirm: () => void
  onDismiss: () => void
}) {
  const info = commandInfo(id)
  const keys = keysFor(id)
  const custom = isCustomized(id)

  return (
    <div className="px-4" data-command={id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4 max-sm:py-3">
        <div className="min-w-0 flex-1 basis-48 max-sm:basis-28">
          {/* The name, then where its keys work as soft chips beside it (no tray; not on a phone, where they'd
            push the keys under the name); when, in muted words, below. */}
          <h3 className="flex flex-wrap items-center gap-1.5 text-sm font-medium tracking-[-0.01em]">
            <span className="mr-0.5">{info.label}</span>
            {areaBadges(id).map((label) => (
              <span
                key={label}
                className="hidden h-5 items-center rounded-full bg-wash px-2 text-[11px] font-medium tracking-normal text-fg-muted sm:inline-flex"
              >
                {label}
              </span>
            ))}
            {custom && (
              <span className="inline-flex h-5 items-center rounded-full bg-brand/10 px-2 text-[11px] font-medium tracking-normal text-brand">
                Changed
              </span>
            )}
          </h3>
          {whenText(id) && <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{whenText(id)}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {keys.map((key, index) =>
            editing === index ? (
              <Recorder key={index} onRecorded={onRecorded} onCancel={onCancel} />
            ) : (
              <button
                key={index}
                type="button"
                onClick={() => onEdit(index)}
                title="Change shortcut"
                aria-label={`${info.label}: ${formatShortcut(key)}. Change`}
                className="rounded-[7px] p-0.5 transition-colors hover:bg-wash focus-visible:shadow-control-focus focus-visible:outline-none"
              >
                <Kbd shortcut={key} active={lit.has(`${id} ${key}`)} held={held} />
              </button>
            ),
          )}
          {editing === null && <Recorder onRecorded={onRecorded} onCancel={onCancel} />}
          {!keys.length && editing !== null && (
            <button
              type="button"
              onClick={() => onEdit(null)}
              className="h-7 rounded-[6px] px-2 text-[13px] text-fg-subtle transition-colors hover:bg-wash hover:text-foreground"
            >
              Add shortcut
            </button>
          )}
          <Menu
            trigger={(props) => (
              <IconButton label={`${info.label} options`} size="xs" {...props}>
                <IconMore />
              </IconButton>
            )}
          >
            <MenuItem onSelect={() => onEdit(null)} disabled={keys.length >= 4}>
              Add shortcut
            </MenuItem>
            {keys.length > 1 &&
              keys.map((key, index) => (
                <MenuItem key={key} onSelect={() => onRemove(index)}>
                  Remove {formatShortcut(key)}
                </MenuItem>
              ))}
            <MenuItem onSelect={onRemoveAll} disabled={!keys.length}>
              {keys.length > 1 ? 'Remove all' : 'Remove shortcut'}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={onReset} disabled={!custom}>
              Reset to default
            </MenuItem>
          </Menu>
        </div>
      </div>
      {pending && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-wash px-3 py-2 text-[13px] leading-5">
          <p className="min-w-0 flex-1 basis-60 text-fg-muted">
            <Kbd shortcut={pending.key} className="mr-1 align-middle" />
            {pending.taken.length > 0 && (
              <>is already used by {pending.taken.map((other) => COMMANDS[other].label).join(', ')}, in the same part of the app. </>
            )}
            {pending.reserved && <>Your browser usually keeps this shortcut for itself, so it may not reach Lunal.</>}
          </p>
          <div className="flex shrink-0 gap-1.5">
            <Button size="xs" variant="ghost" onClick={onDismiss}>
              Cancel
            </Button>
            <Button size="xs" variant="primary" onClick={onConfirm}>
              {pending.taken.length ? 'Replace' : 'Use anyway'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift'])

/** The keys held down now, so the list's keycaps can look pressed. Not while typing or recording a shortcut. */
function useHeldKeys() {
  const [held, setHeld] = useState<HeldKeys>(NOTHING_HELD)
  useEffect(() => {
    let keys = new Set<string>()
    const reset = () => {
      keys = new Set()
      setHeld(NOTHING_HELD)
    }
    const update = (event: KeyboardEvent, down: boolean) => {
      const modified = event.metaKey || event.ctrlKey || event.altKey
      const recording = event.target instanceof Element && !!event.target.closest('[data-keybinding-capture]')
      if (recording || (!modified && readContext(event.target).editableFocus)) return reset()
      if (!MODIFIER_KEYS.has(event.key)) for (const name of keyNames(event)) keys[down ? 'add' : 'delete'](name)
      // On a Mac a key let go while ⌘ is held sends no keyup: forget them all with ⌘.
      if (!down && event.key === 'Meta') keys = new Set()
      setHeld({ meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, keys: new Set(keys) })
    }
    const onDown = (event: KeyboardEvent) => !event.repeat && update(event, true)
    const onUp = (event: KeyboardEvent) => update(event, false)
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('blur', reset)
    }
  }, [])
  return held
}

/** How long, after a key that types something, a second key may follow to make a sequence ("g c"). */
const SEQUENCE_MS = 1200

/** Listens for the keys of a new shortcut, or a two-key sequence. Escape (alone) or leaving it cancels. */
function Recorder({ onRecorded, onCancel }: { onRecorded: (key: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [held, setHeld] = useState('')
  /** The first key of a sequence, waiting for a second. */
  const [first, setFirst] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    ref.current?.focus()
    return () => clearTimeout(timer.current)
  }, [])

  return (
    <span
      ref={ref}
      tabIndex={0}
      role="textbox"
      aria-label="Press the new shortcut's keys. Escape cancels."
      data-keybinding-capture
      onBlur={onCancel}
      onKeyDown={(event) => {
        const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
        // Tab still moves on.
        if (plain && event.key === 'Tab') return
        event.preventDefault()
        event.stopPropagation()
        if (plain && event.key === 'Escape') return onCancel()
        const key = shortcutFromEvent(event.nativeEvent)
        if (!key) {
          // Just modifiers so far: shown while held.
          setHeld(
            (isMac
              ? [event.ctrlKey && '⌃', event.altKey && '⌥', event.shiftKey && '⇧', event.metaKey && '⌘']
              : [event.ctrlKey && 'Ctrl', event.metaKey && 'Win', event.altKey && 'Alt', event.shiftKey && 'Shift']
            )
              .filter(Boolean)
              .join(isMac ? '' : '+'),
          )
          return
        }
        clearTimeout(timer.current)
        if (first) return onRecorded(`${first} ${key}`)
        const chord = parseShortcut(key)
        // A key that types something may start a sequence: wait a moment for a second.
        if (chord && typesText(chord)) {
          setFirst(key)
          timer.current = setTimeout(() => onRecorded(key), SEQUENCE_MS)
        } else onRecorded(key)
      }}
      onKeyUp={(event) => !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && setHeld('')}
      className={cx(
        'inline-flex h-[26px] min-w-28 items-center justify-center rounded-[7px] bg-surface px-2 text-[12.5px] text-fg-muted shadow-control-focus outline-none',
        'animate-pulse motion-reduce:animate-none',
      )}
    >
      {first ? `${formatShortcut(first)} then…` : held || 'Press keys…'}
    </span>
  )
}
