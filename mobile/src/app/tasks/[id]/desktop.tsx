import { StatusBar } from 'expo-status-bar'
import * as Clipboard from 'expo-clipboard'
import { Stack } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, View } from 'react-native'
import { KeyboardController, KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import Button from '@/components/Button'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import KeyBar, { Key } from '@/components/tasks/KeyBar'
import WithSandbox from '@/components/tasks/WithSandbox'
import { Text, TextInput } from '@/components/Text'
import type { Task } from '@/hooks/useTasks'
import { api, apiErrorMessage } from '@/lib/api'
import { desktopPage } from '@/lib/desktopPage'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { getPref, setPref } from '@/lib/prefs'
import { noFocusRing, useColors } from '@/lib/theme'

/** The sandbox's Linux desktop, streamed to the phone. */
export default function DesktopScreen() {
  if (Platform.OS === 'web')
    return (
      <EmptyState
        ios="display"
        md="desktop_windows"
        title="The desktop is in the app"
        line="Open this task on your phone, or in Lunal on the web."
      />
    )
  return <WithSandbox>{(task) => <Desktop key={task.id} task={task} />}</WithSandbox>
}

type Status = { state: 'off' | 'starting' } | { state: 'connecting' | 'on'; url: string } | { state: 'closed'; message: string }
/** Told once how a finger is a mouse. */
const HINT = 'lunal.desktop.hint'

function Desktop({ task }: { task: Task }) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  const key = `lunal.desktop.${task.id}`
  const view = useRef<WebView<object>>(null)
  const [status, setStatus] = useState<Status>({ state: 'off' })
  const [stopping, setStopping] = useState(false)
  /** Laid along the phone with nothing around it. */
  const [full, setFull] = useState(false)
  /** Touches size and move the picture, instead of being the mouse. */
  const [moving, setMoving] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState('')
  const [hint, setHint] = useState(() => !getPref(HINT))
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0))
  const on = status.state === 'on'
  const url = status.state === 'connecting' || status.state === 'on' ? status.url : null

  /** Back to the plain view: a new page starts there too. */
  const plain = () => {
    setFull(false)
    setMoving(false)
    setZoom(1)
    setTyping(false)
  }
  const start = async () => {
    setStatus({ state: 'starting' })
    plain()
    try {
      // The first time it may have to be installed: up to a few minutes. After that, seconds.
      const session = await api.post<{ url: string; hosted?: boolean }>(`/tasks/${task.id}/desktop`, undefined, { timeout: 330_000 })
      // A Windows or Mac sandbox's screen comes in its provider's viewer, which this page can't drive.
      if (session.hosted) return setStatus({ state: 'closed', message: 'Open this desktop in Lunal on the web' })
      const link = new URL(session.url)
      // Shrunk to the phone, rather than the desktop taking the phone's size: the agent and web keep theirs.
      link.searchParams.set('resize', 'scale')
      setStatus({ state: 'connecting', url: link.toString() })
      setPref(key, '1')
    } catch (error) {
      setStatus({ state: 'closed', message: apiErrorMessage(error) })
    }
  }

  // It was on when this was last left: back to it. Otherwise it's got ready, to be there at once when it's turned on.
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    if (getPref(key) && task.sandbox?.status === 'RUNNING') void start()
    else if (task.sandbox) api.post(`/tasks/${task.id}/desktop/prepare`, { wake: true }, { timeout: 330_000 }).catch(() => {})
  })

  const stop = async () => {
    if (!(await confirmDestructive('Stop the desktop?', 'Everything open on it closes. The sandbox and your work stay.', 'Stop'))) return
    setStopping(true)
    try {
      await api.delete(`/tasks/${task.id}/desktop`, { timeout: 60_000 })
      setStatus({ state: 'off' })
      plain()
      setPref(key, '')
    } catch (error) {
      notify("Couldn't stop the desktop", apiErrorMessage(error))
    } finally {
      setStopping(false)
    }
  }

  const lost = (message: string) => {
    plain()
    setStatus({ state: 'closed', message })
  }
  const onMessage = (event: WebViewMessageEvent) => {
    let message: { action?: string; value?: unknown }
    try {
      message = JSON.parse(event.nativeEvent.data) as typeof message
    } catch {
      return
    }
    if (message.action === 'zoom') return setZoom(Number(message.value) || 1)
    if (message.action === 'disconnectrx') lost('Lost the connection to the desktop.')
    else if (message.value === 'connected') setStatus((now) => (now.state === 'connecting' ? { state: 'on', url: now.url } : now))
    // It tries again by itself after a drop.
    else if (message.value === 'connecting') setStatus((now) => (now.state === 'on' ? { state: 'connecting', url: now.url } : now))
  }

  /** One after another, in the order they were pressed. */
  const line = useRef<Promise<unknown>>(Promise.resolve())
  const act = (action: { type: 'type'; text: string } | { type: 'key'; keys: string }) => {
    line.current = line.current
      .then(() => api.post(`/tasks/${task.id}/desktop/actions`, action, { timeout: 40_000 }))
      .catch((error: unknown) => {
        haptics.error()
        notify("That didn't reach the desktop", apiErrorMessage(error))
      })
  }
  /** Core takes 5,000 characters at a time. */
  const write = (value: string) => {
    const letters = [...value]
    for (let from = 0; from < letters.length; from += 2000) act({ type: 'type', text: letters.slice(from, from + 2000).join('') })
  }
  const press = (keys: string) => () => act({ type: 'key', keys })
  /** Return: what's in the field goes to the desktop; with nothing in it, Return does. */
  const send = () => {
    if (!text) return act({ type: 'key', keys: 'Return' })
    write(text)
    setText('')
  }
  const paste = async () => {
    const copied = await Clipboard.getStringAsync()
    if (!copied) return notify('Nothing to paste', 'Copy some text on the phone first.')
    haptics.press()
    write(copied)
  }

  const run = (script: string) => view.current?.injectJavaScript(`${script}; true`)
  const setMove = (next: boolean) => {
    haptics.select()
    if (next) void KeyboardController.dismiss()
    setMoving(next)
    run(`window.move(${next})`)
  }
  const setFullScreen = (next: boolean) => {
    haptics.select()
    void KeyboardController.dismiss()
    setTyping(false)
    setMoving(false)
    setFull(next)
    run(`window.move(false); window.turn(${next})`)
  }
  const fit = () => {
    setMove(false)
    run('window.fit()')
  }
  const gotIt = () => {
    setHint(false)
    setPref(HINT, '1')
  }

  // Android's Back leaves full screen first.
  useEffect(() => {
    if (!full) return
    const watch = BackHandler.addEventListener('hardwareBackPress', () => {
      setFull(false)
      setMoving(false)
      view.current?.injectJavaScript('window.move(false); window.turn(false); true')
      return true
    })
    return () => watch.remove()
  }, [full])

  const busy = status.state === 'starting' || status.state === 'connecting'
  const tone = on ? c.success : busy ? c.warning : status.state === 'closed' ? c.danger : c.fgFaint
  const label = on
    ? 'Connected'
    : status.state === 'starting'
      ? 'Starting'
      : busy
        ? 'Connecting'
        : status.state === 'closed'
          ? 'Disconnected'
          : 'Off'
  const zoomed = zoom > 1.05

  return (
    <View style={[styles.fill, { backgroundColor: full ? '#000000' : c.background }]}>
      <Stack.Screen options={{ headerShown: !full }} />
      {full && <StatusBar hidden />}
      {!full && (
        <View style={[styles.bar, { backgroundColor: c.tray, borderColor: c.border }]}>
          <View style={styles.status} accessible accessibilityLabel={`Desktop: ${label}`}>
            <View style={[styles.dot, { backgroundColor: tone }]} />
            <Text numberOfLines={1} style={[styles.statusText, { color: c.fgMuted }]}>
              {label}
            </Text>
          </View>
          {on && (
            <>
              <IconButton
                label={moving ? 'Done zooming' : 'Zoom and move'}
                ios="plus.magnifyingglass"
                md="zoom_in"
                on={moving || zoomed}
                onPress={() => setMove(!moving)}
              />
              <IconButton label="Paste from the phone" ios="doc.on.clipboard" md="content_paste" size={17} onPress={() => void paste()} />
              <IconButton
                label="Full screen, sideways"
                ios="arrow.up.left.and.arrow.down.right"
                md="fullscreen"
                size={17}
                onPress={() => setFullScreen(true)}
              />
            </>
          )}
          {status.state !== 'off' && (
            <IconButton
              label="Reconnect"
              ios="arrow.clockwise"
              md="refresh"
              size={17}
              disabled={busy || stopping}
              onPress={() => void start()}
            />
          )}
          {/* Turns it on and off: red while it's on, as a tap stops it. */}
          <IconButton
            label={status.state === 'off' ? 'Start desktop' : 'Stop desktop'}
            ios="power"
            md="power_settings_new"
            color={status.state === 'off' ? c.fgMuted : c.danger}
            loading={stopping}
            disabled={status.state === 'starting'}
            onPress={() => void (status.state === 'off' ? start() : stop())}
          />
        </View>
      )}

      {/* Resized once when the keyboard opens, not along with it: the viewer sizes the picture anew each time. */}
      <View style={[styles.fill, on && styles.black, { paddingBottom: full || !on ? 0 : Math.max(0, keyboard - insets.bottom) }]}>
        <View style={styles.fill}>
          {url && (
            <WebView
              key={url}
              ref={view}
              // The viewer's own scheme: a secure page can't frame one that isn't.
              source={{ html: desktopPage(url), baseUrl: `${new URL(url).protocol}//desktop.lunal.invalid` }}
              originWhitelist={['*']}
              onShouldStartLoadWithRequest={(request) =>
                !request.isTopFrame || /^(about:blank$|https?:\/\/desktop\.lunal\.invalid\/?$)/.test(request.url)
              }
              setSupportMultipleWindows={false}
              onMessage={onMessage}
              onContentProcessDidTerminate={() => lost('The phone closed it to free memory.')}
              onRenderProcessGone={() => lost('The phone closed it to free memory.')}
              onError={({ nativeEvent }) => lost(nativeEvent.description)}
              mixedContentMode="always"
              scrollEnabled={false}
              bounces={false}
              overScrollMode="never"
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              hideKeyboardAccessoryView
              allowsLinkPreview={false}
              webviewDebuggingEnabled={__DEV__}
              style={[styles.black, { opacity: on ? 1 : 0 }]}
            />
          )}
          {on && !full && (moving || hint) && (
            <View style={styles.tip} pointerEvents="box-none">
              <View style={[styles.pill, { backgroundColor: c.surface, borderColor: c.border }]}>
                <Text style={[styles.tipText, { color: c.fgMuted }]}>
                  {moving ? 'Pinch to zoom, drag to move' : 'Tap to click, hold for a right click, two fingers to scroll'}
                </Text>
                {moving && zoomed && <Button small variant="ghost" label="Fit" onPress={fit} />}
                <Button small variant="soft" label={moving ? 'Done' : 'Got it'} onPress={moving ? () => setMove(false) : gotIt} />
              </View>
            </View>
          )}
          {!on && (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: c.background }]}>
              {busy ? (
                <View style={styles.center}>
                  <ActivityIndicator color={c.fgSubtle} />
                  <Text style={[styles.note, { color: c.fgMuted }]}>
                    {status.state === 'starting' ? 'Starting the desktop…' : 'Connecting…'}
                  </Text>
                  {status.state === 'starting' && (
                    <Text style={[styles.small, { color: c.fgSubtle }]}>The first time can take a few minutes</Text>
                  )}
                </View>
              ) : (
                <EmptyState
                  ios="display"
                  md="desktop_windows"
                  title={status.state === 'closed' ? 'Desktop disconnected' : 'Desktop is off'}
                  line={status.state === 'closed' ? status.message : 'A Linux desktop for apps the agent opens'}
                >
                  <View style={styles.start}>
                    <Button
                      small
                      label={status.state === 'closed' ? 'Reconnect' : 'Start desktop'}
                      icon={
                        <Icon
                          ios={status.state === 'closed' ? 'arrow.clockwise' : 'power'}
                          md={status.state === 'closed' ? 'refresh' : 'power_settings_new'}
                          size={15}
                          color={c.background}
                        />
                      }
                      onPress={() => void start()}
                    />
                  </View>
                </EmptyState>
              )}
            </View>
          )}
        </View>
      </View>

      {on && !full && (
        <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
          {typing && (
            <View style={[styles.typing, { backgroundColor: c.background, borderTopColor: c.border }]}>
              <TextInput
                value={text}
                onChangeText={setText}
                autoFocus
                onBlur={() => setTyping(false)}
                onSubmitEditing={send}
                submitBehavior="submit"
                onKeyPress={({ nativeEvent }) => {
                  if (nativeEvent.key === 'Backspace' && !text) act({ type: 'key', keys: 'BackSpace' })
                }}
                placeholder="Type on the desktop"
                placeholderTextColor={c.fgFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                smartInsertDelete={false}
                returnKeyType="send"
                accessibilityLabel="Text to type on the desktop"
                style={[styles.input, { color: c.foreground, backgroundColor: c.wash, borderColor: c.border }]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={text ? 'Type it on the desktop' : 'Press Return'}
                hitSlop={6}
                onPress={() => {
                  haptics.press()
                  send()
                }}
                style={({ pressed }) => [styles.send, { backgroundColor: c.foreground }, pressed && { opacity: 0.8 }]}
              >
                <Icon ios={text ? 'arrow.up' : 'return'} md={text ? 'arrow_upward' : 'keyboard_return'} size={16} color={c.background} />
              </Pressable>
            </View>
          )}
          <KeyBar
            bottom={insets.bottom}
            pinned={
              <Key
                label={typing ? 'Hide keyboard' : 'Show keyboard'}
                ios={typing ? 'keyboard.chevron.compact.down' : 'keyboard'}
                md={typing ? 'keyboard_hide' : 'keyboard'}
                onPress={() => {
                  if (typing) return void KeyboardController.dismiss()
                  if (moving) setMove(false)
                  setTyping(true)
                }}
              />
            }
          >
            <Key label="Escape" text="esc" onPress={press('Escape')} />
            <Key label="Tab" text="tab" onPress={press('Tab')} />
            <Key label="Return" ios="return" md="keyboard_return" onPress={press('Return')} />
            <Key label="Delete" ios="delete.left" md="backspace" onPress={press('BackSpace')} />
            <Key label="Left" ios="arrow.left" md="arrow_back" onPress={press('Left')} />
            <Key label="Up" ios="arrow.up" md="arrow_upward" onPress={press('Up')} />
            <Key label="Down" ios="arrow.down" md="arrow_downward" onPress={press('Down')} />
            <Key label="Right" ios="arrow.right" md="arrow_forward" onPress={press('Right')} />
            {KEYS.map(({ label, text, keys }) => (
              <Key key={keys} label={label} text={text} onPress={press(keys)} />
            ))}
          </KeyBar>
        </KeyboardStickyView>
      )}

      {/* Beside the picture, held sideways: it doesn't reach the phone's ends. */}
      {full && (
        <View style={[styles.floating, { bottom: insets.bottom + 8 }]} pointerEvents="box-none">
          <Round
            label="Leave full screen"
            ios="arrow.down.right.and.arrow.up.left"
            md="fullscreen_exit"
            onPress={() => setFullScreen(false)}
          />
          <Round
            label={moving ? 'Done zooming' : 'Zoom and move'}
            ios="plus.magnifyingglass"
            md="zoom_in"
            on={moving}
            onPress={() => setMove(!moving)}
          />
          {zoomed && <Round label="Fit" ios="arrow.up.left.and.down.right.magnifyingglass" md="zoom_out_map" onPress={fit} />}
        </View>
      )}
    </View>
  )
}

/** A round button over the picture in full screen, its icon turned with it. */
function Round({
  label,
  ios,
  md,
  on,
  onPress,
}: {
  label: string
  ios: Parameters<typeof Icon>[0]['ios']
  md: Parameters<typeof Icon>[0]['md']
  on?: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.round, { backgroundColor: on ? '#ededed' : 'rgba(44, 44, 48, 0.85)' }, pressed && { opacity: 0.7 }]}
    >
      <View style={styles.sideways}>
        <Icon ios={ios} md={md} size={18} color={on ? '#111113' : '#ededed'} />
      </View>
    </Pressable>
  )
}

const KEYS = [
  { label: 'Copy', text: '^C', keys: 'ctrl+c' },
  { label: "Paste the desktop's own clipboard", text: '^V', keys: 'ctrl+v' },
  { label: 'Select all', text: '^A', keys: 'ctrl+a' },
  { label: 'Undo', text: '^Z', keys: 'ctrl+z' },
  { label: "The browser's address bar", text: '^L', keys: 'ctrl+l' },
  { label: 'Page up', text: 'pgup', keys: 'Prior' },
  { label: 'Page down', text: 'pgdn', keys: 'Next' },
]

const styles = StyleSheet.create({
  fill: { flex: 1 },
  black: { backgroundColor: '#000000' },
  // The Browser's bar.
  bar: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  status: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { flexShrink: 1, fontSize: 13.5 },
  tip: { position: 'absolute', left: 12, right: 12, top: 12, alignItems: 'center' },
  pill: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 14,
    paddingRight: 7,
    paddingVertical: 7,
  },
  tipText: { flexShrink: 1, fontSize: 13.5, lineHeight: 18, marginRight: 4 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  note: { fontSize: 14 },
  small: { fontSize: 13 },
  start: { marginTop: 14 },
  typing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 0,
    fontSize: 16,
    ...noFocusRing,
  },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  floating: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 12 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  sideways: { transform: [{ rotate: '90deg' }] },
})
