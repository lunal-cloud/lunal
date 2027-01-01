import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentCommand } from '@lunal/shared'
import { IconAdd, IconChevronUp, IconStop, IconUpload } from '@/icons'
import Button, { IconButton } from '@/components/ui/Button'
import Menu, { MenuItem } from '@/components/ui/Menu'
import { cx } from '@/components/ui/cx'
import { useCommands } from '@/lib/shortcuts/dispatcher'
import { formatShortcut } from '@/lib/shortcuts/keys'
import { useShortcutHint } from '@/lib/shortcuts/store'
import { matches, PHONE, TOUCH, useMediaQuery } from '@/lib/media'
import { AttachmentTray, type AttachmentsState } from '@/components/tasks/Attachments'
import ComposerSuggest, { offeredCommands, PAGE, suggestionsFor, triggerAt, type Suggestion } from '@/components/tasks/ComposerSuggest'
import ModelPicker, { type ModelPickerOptions } from '@/components/tasks/ModelPicker'
import ChoicePicker, { type CommandPicker } from '@/components/tasks/ChoicePicker'

/** Lunal's own commands for the model picker, which open over the box instead of going to the agent. */
const MODEL_COMMANDS = [
  { name: 'model', description: 'Choose a model' },
  { name: 'effort', description: 'Choose the effort' },
]

/**
 * Prompt box. Enter sends, Shift+Enter adds a line. "/" at the start lists the
 * agent's commands, "@" anywhere the task's files. `footer` holds chips
 * inside the box, beside Send; `tray` holds them on the darker band under it.
 * With `onSendNow` (the agent is at work), ⌘Enter and a button beside Send
 * have it drop what it's doing for the message.
 * With `attachments`, "+" adds pictures and files, and so do paste and drop.
 */
export default function Composer({
  value,
  onChange,
  onSubmit,
  onSendNow,
  placeholder,
  phonePlaceholder = placeholder,
  disabled,
  pending,
  onStop,
  stopping,
  footer,
  tray,
  commands,
  modelPicker,
  pickers,
  loadFiles,
  autoFocus,
  minRows = 1,
  attachments,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  /** Given while the agent works: sends without waiting for its next step, cutting short what it's doing. */
  onSendNow?: () => void
  placeholder: string
  /** On a phone: short enough for one line. */
  phonePlaceholder?: string
  disabled?: boolean
  pending?: boolean
  /** Given while the agent works: the send button is Stop while the box is empty (typed text is sent, to steer it). */
  onStop?: () => void
  stopping?: boolean
  footer?: React.ReactNode
  /** Settings on the band under the box: environment, agent, access… */
  tray?: React.ReactNode
  /** The agent's slash commands, for "/". */
  commands?: AgentCommand[]
  modelPicker?: ModelPickerOptions
  /** More of Lunal's "/" commands, each opening a list over the box (/agent, /access…). */
  pickers?: CommandPicker[]
  /** The task's file paths, for "@"; left out where there are no files yet. */
  loadFiles?: () => Promise<string[]>
  autoFocus?: boolean
  minRows?: number
  /** Files sent with the prompt: "+", paste and drop add them. */
  attachments?: AttachmentsState
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // ⌘U: attach files (lib/shortcuts).
  useCommands({
    'chat.attach': () => {
      if (!attachments || disabled || !fileInput.current) return false
      fileInput.current.click()
    },
  })
  const attachHint = useShortcutHint('chat.attach')
  const [dragging, setDragging] = useState(false)
  /** The open picker's command name: model, effort, or one of `pickers`. */
  const [pickerMode, setPickerMode] = useState<string | null>(null)
  const modelPickerOpen = pickerMode !== null

  const phone = useMediaQuery(PHONE)
  // A phone's box is a line shorter: its placeholder is one line.
  const rows = phone ? Math.min(minRows, 2) : minRows

  // Grow with the content, up to a cap.
  const fitHeight = useCallback(() => {
    const textarea = ref.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 320)}px`
  }, [])
  useLayoutEffect(fitHeight, [fitHeight, value, rows])
  // Text wraps differently at another width: measured while the window was narrow, the box would stay tall.
  useEffect(() => {
    const textarea = ref.current
    if (!textarea) return
    let width = textarea.clientWidth
    const sized = new ResizeObserver(() => {
      if (textarea.clientWidth === width) return
      width = textarea.clientWidth
      fitHeight()
    })
    sized.observe(textarea)
    return () => sized.disconnect()
  }, [fitHeight])

  const canSend = !disabled && !pending && value.trim() !== ''

  // The list for "/" and "@": what's typed at the caret, unless Escape put it away.
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [files, setFiles] = useState<string[] | null>(null)
  const found = triggerAt(value, caret)
  const trigger = found && (found.kind === '/' || loadFiles) && found.start !== dismissed ? found : null
  // Each new "@" asks for the files again (the loader caches them for a while): the agent may have made some.
  const fileTrigger = trigger?.kind === '@' ? trigger.start : null
  useEffect(() => {
    if (fileTrigger === null || !loadFiles) return
    let live = true
    loadFiles()
      .then((paths) => live && setFiles(paths))
      .catch(() => live && setFiles((known) => known ?? []))
    return () => {
      live = false
    }
  }, [fileTrigger, loadFiles])
  // Only a page of matches at a time, found without blocking the typing: there can be 100,000 files.
  const hasModelPicker = !!modelPicker
  // Lunal's own commands take the place of an agent's of the same name.
  const ownCommands = useMemo(
    () => [...(hasModelPicker ? MODEL_COMMANDS : []), ...(pickers ?? []).map(({ name, description }) => ({ name, description }))],
    [hasModelPicker, pickers],
  )
  const pickerFor = (text: string) => ownCommands.find((command) => `/${command.name}` === text)?.name
  const offered = useMemo(
    () =>
      offeredCommands([
        ...(commands ?? []).filter((command) => !ownCommands.some((own) => own.name === command.name.toLowerCase())),
        ...ownCommands,
      ]),
    [commands, ownCommands],
  )
  const [limit, setLimit] = useState(PAGE)
  const query = useDeferredValue(trigger ? `${trigger.kind}${trigger.query}` : null)
  useEffect(() => setLimit(PAGE), [query])
  const { items, more } = useMemo(
    () => suggestionsFor(query === null ? null : { kind: query[0] as '/' | '@', query: query.slice(1), start: 0 }, offered, files, limit),
    [query, offered, files, limit],
  )
  const showMore = useCallback(() => setLimit((shown) => shown + PAGE), [])
  // Only when there's something to pick: nothing shows for an agent that hasn't listed its commands yet.
  const showList = !modelPickerOpen && trigger !== null && items.length > 0
  const current = Math.min(active, Math.max(items.length - 1, 0))

  // Says what / and @ do, once they do something. Not on a phone: it wouldn't fit on the line.
  const offers = [offered.length ? '/ for commands' : '', loadFiles ? '@ for files' : ''].filter(Boolean)
  const shownPlaceholder = phone ? phonePlaceholder : !disabled && offers.length ? `${placeholder} Type ${offers.join(', ')}` : placeholder

  const syncCaret = () => setCaret(ref.current?.selectionStart ?? 0)

  // Focused on arrival with the caret after any text already there (a kept draft), not before it.
  // Not on a touch screen, where it would open the keyboard over the page.
  useEffect(() => {
    const box = ref.current
    if (!autoFocus || !box || matches(TOUCH)) return
    box.focus()
    box.setSelectionRange(box.value.length, box.value.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it arrives or becomes usable
  }, [autoFocus])

  const pickFiles = (input: HTMLInputElement) => {
    if (input.files?.length) attachments?.add([...input.files])
    input.value = ''
    ref.current?.focus()
  }
  const openPicker = (mode: string, draft: string) => {
    onChange(draft)
    setCaret(0)
    setActive(0)
    if (!matches(TOUCH)) ref.current?.focus()
    setPickerMode(mode)
  }
  const typedPicker = pickerFor(value.trim().toLowerCase())
  const submit = (now = false) => {
    if (disabled || modelPickerOpen) return
    if (typedPicker) openPicker(typedPicker, '')
    else if (canSend) (now && onSendNow ? onSendNow : onSubmit)()
  }
  const pick = (item: Suggestion) => {
    if (!trigger) return
    const picked = pickerFor(item.key)
    if (picked) {
      // Suggestions use a deferred query. Only consume a slash token that still matches.
      if (trigger.kind === '/' && picked.includes(trigger.query.toLowerCase())) {
        openPicker(picked, value.replace(/^\/\S*[ \t]*/, ''))
      }
      return
    }
    const end = trigger.start + 1 + trigger.query.length
    const next = value.slice(0, trigger.start) + item.insert + value.slice(end).replace(/^ /, '')
    const at = trigger.start + item.insert.length
    onChange(next)
    setActive(0)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(at, at)
      setCaret(at)
    })
  }

  return (
    <>
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        data-composer
        className="relative rounded-[16px] bg-tray p-1"
        onDragOver={(event) => {
          if (!attachments || disabled || !event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(event) => {
          if (!attachments || disabled) return
          const files = [...event.dataTransfer.files]
          setDragging(false)
          if (!files.length) return
          event.preventDefault()
          attachments.add(files)
          ref.current?.focus()
        }}
      >
        {showList && (
          <ComposerSuggest
            items={items}
            active={current}
            kind={trigger.kind}
            more={more}
            onMore={showMore}
            onPick={pick}
            onHover={setActive}
          />
        )}
        <div
          className={cx(
            'rounded-2xl bg-surface shadow-card transition-shadow duration-150 hover:shadow-card-hover focus-within:shadow-control-focus focus-within:hover:shadow-control-focus',
            dragging && 'shadow-control-focus',
          )}
        >
          {attachments && <AttachmentTray items={attachments.items} onRemove={attachments.remove} />}
          <textarea
            ref={ref}
            rows={rows}
            value={value}
            disabled={disabled}
            placeholder={shownPlaceholder}
            aria-label="Message"
            onChange={(event) => {
              onChange(event.target.value)
              setCaret(event.target.selectionStart)
              setActive(0)
              setDismissed(null)
            }}
            onSelect={syncCaret}
            onPaste={(event) => {
              if (!attachments) return
              const files = [...event.clipboardData.files]
              // Copied text that also comes as a picture (a spreadsheet's cells) pastes as text.
              if (!files.length || event.clipboardData.getData('text/plain')) return
              event.preventDefault()
              attachments.add(files)
            }}
            onBlur={() => setDismissed(trigger?.start ?? null)}
            onFocus={() => setDismissed(null)}
            onKeyDown={(event) => {
              if (typedPicker && !event.shiftKey && !event.nativeEvent.isComposing && ['Enter', 'Tab'].includes(event.key)) {
                event.preventDefault()
                submit()
                return
              }
              if (showList && !event.nativeEvent.isComposing) {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  if (!items.length) return
                  const down = event.key === 'ArrowDown'
                  // Past the last row shown: the next page, when there is one.
                  if (down && current === items.length - 1 && more) {
                    showMore()
                    setActive(current + 1)
                  } else setActive((current + (down ? 1 : -1) + items.length) % items.length)
                  return
                }
                if (
                  (event.key === 'Enter' || event.key === 'Tab') &&
                  !event.shiftKey &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  items[current]
                ) {
                  event.preventDefault()
                  pick(items[current]!)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setDismissed(trigger.start)
                  return
                }
              }
              // On a touch screen Enter adds a line (its keyboard has no Shift+Enter): the send button sends.
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !matches(TOUCH)) {
                event.preventDefault()
                submit(event.metaKey || event.ctrlKey)
              }
              // Escape leaves the box, so single-key shortcuts ("c", "g c") work; while the agent works it stops it (lib/shortcuts).
              if (event.key === 'Escape' && !event.shiftKey && !onStop && !event.nativeEvent.isComposing) event.currentTarget.blur()
            }}
            className="block w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[15px] leading-6 outline-none placeholder:text-fg-faint focus-visible:outline-none disabled:opacity-55"
          />
          <div className="flex items-center gap-1 px-2 pb-2">
            {attachments && (
              <>
                <Menu
                  side="top"
                  align="start"
                  width="w-56"
                  trigger={(props) => (
                    <button
                      type="button"
                      {...props}
                      aria-label="Upload from device"
                      title="Upload from device"
                      disabled={disabled}
                      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-wash hover:text-foreground aria-expanded:bg-wash aria-expanded:text-foreground disabled:opacity-50 touch:size-8"
                    >
                      <IconAdd className="size-4" />
                    </button>
                  )}
                >
                  <MenuItem icon={<IconUpload />} hint={attachHint} onSelect={() => fileInput.current?.click()}>
                    Upload from device
                  </MenuItem>
                </Menu>
                <input ref={fileInput} type="file" multiple hidden onChange={(event) => pickFiles(event.currentTarget)} />
              </>
            )}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">{footer}</div>
            {onSendNow && value.trim() && !typedPicker && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!canSend}
                title={`Stop what it’s doing and read this now (${formatShortcut('mod+enter')})`}
                onClick={() => submit(true)}
                className="mr-1 shrink-0 [--h:28px] touch:[--h:32px]"
              >
                Send now
              </Button>
            )}
            {onStop && !value.trim() ? (
              <IconButton
                type="button"
                label="Stop the agent"
                variant="primary"
                size="sm"
                loading={stopping}
                onClick={onStop}
                className="btn-round shrink-0 [--h:28px] touch:[--h:32px]"
              >
                <IconStop className="size-3.5" />
              </IconButton>
            ) : (
              <IconButton
                type="submit"
                label="Send (Enter)"
                variant="primary"
                size="sm"
                loading={pending}
                disabled={!canSend && !pending}
                className="btn-round shrink-0 [--h:28px] disabled:opacity-30 touch:[--h:32px]"
              >
                <IconChevronUp className="size-4 [&_*]:stroke-2" />
              </IconButton>
            )}
          </div>
        </div>
        {/* One line: a long branch name gives way (truncated) to what's beside it. */}
        {tray && <div className="flex min-w-0 items-center gap-0.5 px-1.5 pt-1.5 pb-1">{tray}</div>}
      </form>
      {pickerMode && pickers?.some((picker) => picker.name === pickerMode) && (
        <ChoicePicker
          picker={pickers.find((picker) => picker.name === pickerMode)!}
          anchorRef={formRef}
          onClose={(restoreFocus) => {
            setPickerMode(null)
            if (restoreFocus && !matches(TOUCH)) ref.current?.focus({ preventScroll: true })
          }}
        />
      )}
      {modelPicker && (pickerMode === 'model' || pickerMode === 'effort') && (
        <ModelPicker
          options={modelPicker}
          mode={pickerMode}
          anchorRef={formRef}
          onClose={(restoreFocus) => {
            setPickerMode(null)
            if (restoreFocus && !matches(TOUCH)) ref.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </>
  )
}
