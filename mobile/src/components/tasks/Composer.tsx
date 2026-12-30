import type { AgentCommand } from '@lunal/shared'
import { type ComponentRef, type ReactNode, useDeferredValue, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native'
import Icon from '@/components/Icon'
import { showActions } from '@/components/Sheet'
import { AttachmentTray } from '@/components/tasks/Attachments'
import { Text, TextInput } from '@/components/Text'
import { ATTACHMENT_LIMITS, type AttachmentsState } from '@/lib/attachments'
import { usePref } from '@/lib/prefs'
import { offeredCommands, PAGE, suggestionsFor, triggerAt, type Suggestion } from '@/lib/suggest'
import { monoFont, noFocusRing, useColors } from '@/lib/theme'

/** One of Lunal's own "/" commands: it opens a sheet instead of going to the agent. */
export interface ComposerCommand {
  name: string
  description: string
  open: () => void
}

/**
 * The prompt box, web's Composer for a phone: Return adds a line, the round
 * button sends. "/" at the start lists the agent's commands, "@" anywhere the
 * task's files. It keeps its own text (a draft under `draftKey`), so typing
 * draws this box and nothing else on the screen.
 */
export default function Composer({
  draftKey,
  onSubmit,
  onSendNow,
  onFocusChange,
  placeholder,
  disabled,
  pending,
  onStop,
  stopping,
  footer,
  commands = NO_COMMANDS,
  own = NO_OWN,
  loadFiles,
  attachments,
}: {
  draftKey: string
  onSubmit: (text: string) => void
  /** Given while the agent works: sends without waiting for its next step, cutting short what it's doing. */
  onSendNow?: (text: string) => void
  /** As it's tapped and left, before the keyboard moves. */
  onFocusChange?: (focused: boolean) => void
  placeholder: string
  disabled?: boolean
  pending?: boolean
  /** Given while the agent works: the send button is Stop while the box is empty (typed text is sent, to steer it). */
  onStop?: () => void
  stopping?: boolean
  /** Chips inside the box, beside Send. */
  footer?: ReactNode
  commands?: AgentCommand[]
  own?: ComposerCommand[]
  /** The task's file paths, for "@"; left out where there are no files yet. */
  loadFiles?: () => Promise<string[]>
  attachments: AttachmentsState
}) {
  const c = useColors()
  const [value, onChange] = usePref(draftKey)
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const [focused, setFocused] = useState(false)
  const focus = (on: boolean) => {
    setFocused(on)
    onFocusChange?.(on)
  }
  const [caret, setCaret] = useState(0)

  // "/" and "@": what's typed at the caret, matched a page at a time without holding up the typing.
  const found = focused ? triggerAt(value, caret) : null
  const trigger = found && (found.kind === '/' || loadFiles) ? found : null
  const [files, setFiles] = useState<string[] | null>(null)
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
  const query = useDeferredValue(trigger ? `${trigger.kind}${trigger.query}` : null)
  const [limit, setLimit] = useState({ query, shown: PAGE })
  const offered = query?.startsWith('/')
    ? offeredCommands([...commands.filter((x) => !own.some((o) => o.name === x.name.toLowerCase())), ...own])
    : []
  const { items, more } = suggestionsFor(
    query === null ? null : { kind: query[0] as '/' | '@', query: query.slice(1), start: 0 },
    offered,
    files,
    limit.query === query ? limit.shown : PAGE,
  )

  const pick = (item: Suggestion) => {
    if (!trigger) return
    const command = trigger.kind === '/' && own.find((o) => `/${o.name}` === item.key)
    if (command) {
      onChange(value.replace(/^\/\S*[ \t]*/, ''))
      return command.open()
    }
    const end = trigger.start + 1 + trigger.query.length
    const at = trigger.start + item.insert.length
    onChange(value.slice(0, trigger.start) + item.insert + value.slice(end).replace(/^ /, ''))
    setCaret(at)
    requestAnimationFrame(() => input.current?.setSelection(at, at))
  }

  const text = value.trim()
  const canSend = !disabled && !pending && text !== ''
  const submit = (send = onSubmit) => {
    const command = own.find((o) => `/${o.name}` === text.toLowerCase())
    if (command) {
      onChange('')
      command.open()
    } else if (canSend) send(text)
  }
  const attach = () =>
    showActions(
      'Add to your message',
      [
        {
          label: 'Camera',
          icon: <Icon ios="camera" md="photo_camera" size={24} color={c.foreground} />,
          onPress: () => void attachments.camera(),
        },
        {
          label: 'Photos',
          icon: <Icon ios="photo.on.rectangle" md="photo_library" size={24} color={c.foreground} />,
          onPress: () => void attachments.photos(),
        },
        { label: 'Files', icon: <Icon ios="folder" md="folder" size={24} color={c.foreground} />, onPress: () => void attachments.files() },
      ],
      { tiles: true, note: ATTACHMENT_LIMITS },
    )

  const stop = onStop && !text

  return (
    <View>
      {trigger && items.length > 0 && (
        <View style={[styles.suggest, { backgroundColor: c.surface, borderColor: c.border }]}>
          <FlatList
            data={items}
            keyExtractor={(item) => item.key}
            keyboardShouldPersistTaps="always"
            style={styles.suggestList}
            onEndReached={() => more && setLimit({ query, shown: (limit.query === query ? limit.shown : PAGE) + PAGE })}
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => pick(item)}
                style={({ pressed }) => [styles.suggestRow, pressed && { backgroundColor: c.washStrong }]}
              >
                <View style={styles.suggestTitle}>
                  <Text numberOfLines={1} style={[styles.suggestLabel, { color: c.foreground }]}>
                    {item.label}
                  </Text>
                  {item.hint ? (
                    <Text numberOfLines={1} style={[styles.suggestHint, { color: c.fgFaint }]}>
                      {item.hint}
                    </Text>
                  ) : null}
                </View>
                {item.detail ? (
                  <Text
                    numberOfLines={1}
                    ellipsizeMode={item.kind === '@' ? 'head' : 'tail'}
                    style={[styles.suggestDetail, { color: c.fgSubtle }]}
                  >
                    {item.detail}
                  </Text>
                ) : null}
              </Pressable>
            )}
          />
        </View>
      )}
      <View style={[styles.box, { backgroundColor: c.surface, borderColor: focused ? c.borderStrong : c.border }]}>
        <AttachmentTray items={attachments.items} onRemove={attachments.remove} />
        <TextInput
          ref={input}
          value={value}
          onChangeText={onChange}
          onSelectionChange={(event) => setCaret(event.nativeEvent.selection.end)}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
          editable={!disabled}
          placeholder={placeholder}
          placeholderTextColor={c.fgFaint}
          multiline
          accessibilityLabel="Message"
          style={[styles.input, { color: c.foreground }]}
        />
        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add photos or files"
            hitSlop={8}
            disabled={disabled}
            onPress={attach}
            style={({ pressed }) => [styles.round, pressed && { backgroundColor: c.washStrong }]}
          >
            <Icon ios="plus" md="add" size={18} color={c.fgMuted} />
          </Pressable>
          <View style={styles.chips}>{footer}</View>
          {onSendNow && canSend && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send now"
              accessibilityHint="Stops what the agent is doing, for it to read this now"
              hitSlop={8}
              onPress={() => submit(onSendNow)}
              style={({ pressed }) => [styles.now, pressed && { backgroundColor: c.washStrong }]}
            >
              <Text numberOfLines={1} style={[styles.nowText, { color: c.fgMuted }]}>
                Send now
              </Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={stop ? 'Stop the agent' : 'Send'}
            accessibilityState={{ disabled: !stop && !canSend, busy: !!(stop ? stopping : pending) }}
            disabled={stop ? stopping : !canSend}
            hitSlop={8}
            onPress={stop ? onStop : () => submit()}
            style={({ pressed }) => [
              styles.round,
              styles.send,
              { backgroundColor: c.foreground, opacity: stop || pending || canSend ? (pressed ? 0.8 : 1) : 0.3 },
            ]}
          >
            {(stop ? stopping : pending) ? (
              <ActivityIndicator size="small" color={c.background} />
            ) : stop ? (
              <Icon ios="stop.fill" md="stop" size={14} color={c.background} />
            ) : (
              <Icon ios="arrow.up" md="arrow_upward" size={18} color={c.background} />
            )}
          </Pressable>
        </View>
      </View>
    </View>
  )
}

const NO_COMMANDS: AgentCommand[] = []
const NO_OWN: ComposerCommand[] = []

const styles = StyleSheet.create({
  box: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    paddingBottom: 8,
    boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
  },
  input: {
    fontSize: 16,
    lineHeight: 22,
    minHeight: 26,
    maxHeight: 176,
    paddingVertical: 0,
    paddingHorizontal: 14,
    textAlignVertical: 'top',
    ...noFocusRing,
  },
  footer: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 8, gap: 2 },
  chips: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  round: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  send: { marginLeft: 2 },
  now: { height: 32, borderRadius: 16, paddingHorizontal: 10, justifyContent: 'center' },
  nowText: { fontSize: 13.5, fontWeight: '500' },
  suggest: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, marginBottom: 8, overflow: 'hidden' },
  suggestList: { maxHeight: 220 },
  suggestRow: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 6, gap: 1 },
  suggestTitle: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  suggestLabel: { fontSize: 14.5, fontWeight: '500' },
  suggestHint: { flex: 1, fontSize: 12, fontFamily: monoFont },
  suggestDetail: { fontSize: 12.5 },
})
