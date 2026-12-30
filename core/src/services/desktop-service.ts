import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { DAEMON_DESKTOP_PATH, DAEMON_ECHO_PATH, DESKTOP_DISPLAY as DISPLAY, xdotoolArgs, type DesktopAction } from '@lunal/shared'
import { errorReason } from '../lib/error-reason.js'
import { desktopPassword } from '../lib/crypto.js'
import { conflict, HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { taskSandbox } from './task-service.js'
import { DESKTOP_PORT, DESKTOP_USER, desktopAuthorization, desktopLinkPrefix, ECHO_PATH, LINK_TTL_MS } from './desktop-access.js'
import { DESKTOP_DIR as DIR, installCommand } from './desktop-install.js'
import { VIEWER_PAGE, VIEWER_SHA256 } from './desktop-viewer.js'
import { previewOrigin } from '../lib/preview-url.js'
import { callDaemon, daemonStatus, notifyDaemon, onDaemonEvent } from './daemon-gateway.js'
import { callSandbox, prepareScreen, runScreen } from './daemon-service.js'
import { SCREEN_DOWNLOADING, STOP_SCREEN } from './windows-screen.js'
import { daemonSocketUrl, endSandboxScreen, getSandboxBrowserUrl, getSandboxScreen, sandboxToucher } from './sandbox-service.js'

export { DESKTOP_PORT }

/*
 * A desktop in the task's sandbox, for people (streamed to the browser) and
 * for agents (screenshots and input). Everything goes through the sandbox's
 * daemon (commands, and the stream like any preview), so it works the same on
 * every provider and nothing in the sandbox is exposed:
 *
 *   KasmVNC on DESKTOP_PORT: the virtual screen (:99) and its stream in one,
 *   │ with its own web viewer, behind a password
 *   ├─ XFCE (taskbar, Thunar files, Mousepad, terminal), window effects off
 *   └─ Chromium
 *        └─ the daemon ─ our preview gateway (checks the ticket, adds the
 *           password) ─ KasmVNC's viewer, framed in the web app
 *
 * Where the provider has a public URL for the daemon's port, the picture and
 * the input skip core: the viewer (still served through the gateway) connects
 * to the daemon itself, which adds the password (daemon/src/desktop-direct.ts).
 *
 * KasmVNC sends the screen as H.264 video where it can (the libraries for it
 * are installed and the browser plays it): a fraction of the data of images
 * when things move. Otherwise as images of only what changed, at a quality that
 * drops while things move and sharpens when they stop.
 *
 * The sandbox image has it installed (off until first opened: a couple of
 * seconds to start); other images install it on first use, about a minute.
 *
 * Windows and macOS sandboxes have a screen of their own, always on, and none of
 * the above runs. Windows' is sent as video by a program of ours on the same
 * port, with its own viewer (windows-screen.ts); macOS' (and Windows' when that
 * can't run) comes in the provider's viewer, framed instead.
 */

export interface ScreenSize {
  width: number
  height: number
}
/** The starting size when nobody is waiting to see it; the viewer resizes the screen to fit its panel. */
const DEFAULT_SIZE: ScreenSize = { width: 1280, height: 800 }
const START_TIMEOUT_MS = 300_000

/** Where the start script finds the desktop's password: never in the script itself. */
const PASSWORD_VAR = 'LUNAL_DESKTOP_PASSWORD'

/*
 * The script starts with only the password's name in it. The daemon runs a
 * command as `bash -lc <script>`, so the script's text is the shell's
 * command line, which anything in the sandbox can list (ps, /proc/<pid>/cmdline)
 * for as long as it runs, and the provider may log. The password comes in the
 * environment instead, and is unset as soon as it's read, so nothing the
 * script starts (the desktop, the browser) inherits it.
 *
 * DESKTOP_PASSWORD itself must not be exported either: it would be if the
 * sandbox's environment already exported one (unset clears that), or if a
 * login file turned on allexport (set +a).
 *
 * What this doesn't hide: the shell's own starting environment
 * (/proc/<pid>/environ) still holds the password while the script runs, and
 * the login files bash -l reads run before it's unset. Both are open only to
 * the sandbox's own user, which can read KasmVNC's password file anyway.
 */
/**
 * Installs what's missing, then starts each piece that isn't already running. Idempotent.
 * Done (READY) once the screen can be watched: the desktop on it comes up in view, a moment later.
 */
const startCommand = ({ width, height }: ScreenSize) => `
set -u +a
unset DESKTOP_PASSWORD
DESKTOP_PASSWORD="\${${PASSWORD_VAR}}"
unset ${PASSWORD_VAR}
D=${DIR}
running() { [ -f $D/$1.pid ] && kill -0 "$(cat $D/$1.pid)" 2>/dev/null; }
listening() { (echo > /dev/tcp/127.0.0.1/${DESKTOP_PORT}) 2>/dev/null; }
# READY, and which viewer it has.
ready() { echo "READY $(sha256sum /usr/share/kasmvnc/www/vnc.html 2>/dev/null | cut -c1-64)"; exit 0; }
# On already, all of it: nothing to do.
if running xvnc && [ -f $D/kasmpasswd ] && pgrep -x xfce4-session >/dev/null 2>&1 && listening; then ready; fi
${installCommand()}
export DISPLAY=${DISPLAY}
# Chromium's JavaScript engine reserves address space up front, which small
# VMs without swap refuse ("V8 process OOM"): allow overcommit, add swap.
# Not waited for: no browser opens by itself.
{
  [ "$(cat /proc/sys/vm/overcommit_memory 2>/dev/null)" = 1 ] || $SUDO sysctl -qw vm.overcommit_memory=1
  if [ -z "$(swapon --show=NAME --noheadings 2>/dev/null)" ] && [ "$(awk '/MemTotal/ {print $2}' /proc/meminfo)" -lt 1500000 ]; then
    [ -f /swapfile ] || { $SUDO fallocate -l 1G /swapfile && $SUDO chmod 600 /swapfile && $SUDO mkswap -q /swapfile; }
    $SUDO swapon /swapfile
  fi
} > /dev/null 2>&1 < /dev/null &
# Chromium needs these in a container however it's opened (our launch, the
# dock, the menu): Debian's launcher reads extra flags from /etc/chromium.d.
[ -f /etc/chromium.d/lunal ] || printf '%s\\n' 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --test-type --disable-dev-shm-usage --disable-gpu"' \\
  | $SUDO tee /etc/chromium.d/lunal >/dev/null 2>&1 || true
# XFCE's panel asks how to set itself up on first start, in a dialog nobody
# is there to answer: give it the default layout (a top bar and a bottom dock).
X=$HOME/.config/xfce4/xfconf/xfce-perchannel-xml; mkdir -p $X
[ -f $X/xfce4-panel.xml ] || cp /etc/xdg/xfce4/panel/default.xml $X/xfce4-panel.xml 2>/dev/null || true
# Dark look, and no screen blanking or lock (it would hide the desktop).
[ -f $X/xsettings.xml ] || cat > $X/xsettings.xml <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xsettings" version="1.0">
  <property name="Net" type="empty">
    <property name="ThemeName" type="string" value="Adwaita-dark"/>
    <property name="IconThemeName" type="string" value="Adwaita"/>
  </property>
</channel>
XML
[ -f $X/xfce4-screensaver.xml ] || cat > $X/xfce4-screensaver.xml <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-screensaver" version="1.0">
  <property name="saver" type="empty"><property name="enabled" type="bool" value="false"/></property>
  <property name="lock" type="empty"><property name="enabled" type="bool" value="false"/></property>
</channel>
XML
# No window effects (shadows, transparency): without a GPU they cost CPU, and
# every changed pixel has to be streamed.
[ -f $X/xfwm4.xml ] || cat > $X/xfwm4.xml <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfwm4" version="1.0">
  <property name="general" type="empty">
    <property name="use_compositing" type="bool" value="false"/>
  </property>
</channel>
XML
start() { name=$1; shift; running $name || { setsid nohup "$@" > $D/$name.log 2>&1 < /dev/null & echo $! > $D/$name.pid; }; }

# A screen this script didn't start holds the display and the port: an earlier
# version's (Xvfb, x11vnc and websockify, or a KasmVNC kept elsewhere). Retire
# it; the session and browser on it go too, and restart below.
if ! running xvnc && xdpyinfo >/dev/null 2>&1; then
  for p in Xvnc Xvfb x11vnc websockify xfce4-session; do pkill -x $p 2>/dev/null; done
  sleep 1
fi
running xvnc || rm -f /tmp/.X${DISPLAY.slice(1)}-lock /tmp/.X11-unix/X${DISPLAY.slice(1)}
printf '%s\\n%s\\n' "$DESKTOP_PASSWORD" "$DESKTOP_PASSWORD" | kasmvncpasswd -u ${DESKTOP_USER} -w $D/kasmpasswd >/dev/null 2>&1
# Its other codecs are too slow without a GPU. Off (images) without the libraries, which older installs lack.
VIDEO=""
ls /usr/lib/*/libavcodec.so.* /usr/lib/*/libavformat.so.* /usr/lib/*/libswscale.so.* >/dev/null 2>&1 && VIDEO="-videoCodec h264"
start xvnc Xvnc ${DISPLAY} -geometry ${width}x${height} -depth 24 -interface 127.0.0.1 -websocketPort ${DESKTOP_PORT} \\
  -httpd /usr/share/kasmvnc/www -sslOnly 0 -SecurityTypes None -KasmPasswordFile $D/kasmpasswd -AlwaysShared -nolisten tcp $VIDEO
for i in $(seq 250); do [ -S /tmp/.X11-unix/X${DISPLAY.slice(1)} ] && listening && break; running xvnc || break; sleep 0.02; done
xdpyinfo >/dev/null 2>&1 || { echo "The desktop server didn't start: $(tail -c 300 $D/xvnc.log)" >&2; exit 1; }
# Desktops started before we used XFCE ran fluxbox: replace it.
pkill -x fluxbox 2>/dev/null || true
# A new session must start clean: pieces left from one that died (a panel, the
# settings store) would fight the new ones over the tray and the theme.
if ! pgrep -x xfce4-session >/dev/null 2>&1; then
  # Exact process names only: pkill -f would match this script's own text.
  left=""
  for p in xfce4-panel xfdesktop xfwm4 xfsettingsd xfconfd xfce4-notifyd Thunar; do pkill -x $p 2>/dev/null && left=1; done
  [ -z "$left" ] || sleep 0.5
  rm -f $D/wm.pid; start wm dbus-launch --exit-with-session xfce4-session
fi
# Lunal's look, once per sandbox (it's the user's after that): its wallpaper (copied in while
# this runs), over a soft dark gradient in case the image is missing, and the Applications menu
# as "Lunal" with its logo. Set on the running desktop, through its session's bus.
[ -f $D/brand.set ] || {
cat > $D/brand.sh <<'SH'
D=$1
  for i in $(seq 200); do pgrep -x xfdesktop >/dev/null && pgrep -x xfce4-panel >/dev/null && [ -f $D/brand/ready ] && break; sleep 0.1; done
  pid=$(pgrep -x xfce4-session | head -1); [ -n "$pid" ] || exit 0
  export $(tr '\\0' '\\n' < /proc/$pid/environ | grep '^DBUS_SESSION_BUS_ADDRESS=')
  # xfdesktop keeps no settings until one is changed, so create them for every name its monitor
  # could have: the display's own outputs, KasmVNC's VNC-0, and the generic names older ones use.
  names="$(xrandr --listmonitors 2>/dev/null | awk 'NR > 1 {print $NF}') VNC-0 0 screen default"
  for m in $names; do
    p=/backdrop/screen0/monitor$m/workspace0
    xfconf-query -c xfce4-desktop -p $p/color-style -n -t int -s 1
    xfconf-query -c xfce4-desktop -p $p/rgba1 -n -t double -s 0.13 -t double -s 0.14 -t double -s 0.22 -t double -s 1
    xfconf-query -c xfce4-desktop -p $p/rgba2 -n -t double -s 0.05 -t double -s 0.05 -t double -s 0.07 -t double -s 1
    if [ -s $D/brand/wallpaper.jpg ]; then
      xfconf-query -c xfce4-desktop -p $p/last-image -n -t string -s $D/brand/wallpaper.jpg
      xfconf-query -c xfce4-desktop -p $p/image-style -n -t int -s 5
    else
      xfconf-query -c xfce4-desktop -p $p/image-style -n -t int -s 0
    fi
  done
  if [ -s $D/brand/logo.png ]; then
    for plugin in $(xfconf-query -c xfce4-panel -l 2>/dev/null | grep -E '^/plugins/plugin-[0-9]+$'); do
      [ "$(xfconf-query -c xfce4-panel -p $plugin 2>/dev/null)" = applicationsmenu ] || continue
      xfconf-query -c xfce4-panel -p $plugin/button-title -n -t string -s Lunal
      xfconf-query -c xfce4-panel -p $plugin/button-icon -n -t string -s $D/brand/logo.png
      xfconf-query -c xfce4-panel -p $plugin/show-button-title -n -t bool -s true
    done
  fi
  touch $D/brand.set
SH
# Its own session, so it outlives this script.
setsid nohup sh $D/brand.sh $D > $D/brand.log 2>&1 < /dev/null &
}
# No app opens by itself: the desktop starts at its home screen (the browser is in the dock).
for i in $(seq 250); do listening && ready; sleep 0.02; done
echo "The desktop stream didn't start: $(tail -c 300 $D/xvnc.log)" >&2; exit 1
`

/** Single-quotes a string for POSIX shells. */
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const exec = (userId: string, sandboxId: string, command: string, timeoutMs: number, env?: Record<string, string>) =>
  callSandbox(userId, sandboxId, 'exec', { command, timeoutMs, ...(env && { env }) }, { timeoutMs: timeoutMs + 10_000 })

/** The task's live sandbox, or why there isn't one. */
const liveSandbox = async (userId: string, taskId: string) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (!task) throw new HttpError(404, 'not_found', 'Task not found.')
  const sandbox = task.sandbox
  // Saved and removed while idle: brought back, work and all.
  if (!sandbox || sandbox.status === 'TERMINATED' || sandbox.status === 'ERROR') return taskSandbox(userId, taskId)
  return sandbox
}

export interface DesktopSession {
  /** KasmVNC's viewer (or on Windows, ours), on the sandbox's own origin, to frame. Works for 12 hours, reconnects included. */
  url: string
  /** The same viewer streaming straight from the sandbox, where that's possible: mostly quicker. `url` is for when it isn't, or can't connect. */
  directUrl?: string
  /** With `directUrl`: a WebSocket each way that says back what it's sent, to tell which is quicker (DAEMON_ECHO_PATH). */
  echo?: { direct: string; lunal: string }
  /** The provider's viewer instead, of the machine's own screen: it doesn't report to the page framing it. */
  hosted?: true
  /** With `hosted`: Lunal's viewer will do, once what it needs has downloaded (see readyScreen). */
  soon?: true
}

const SCREEN_LINK_MS = 12 * 60 * 60_000
/** Windows or macOS: the screen is the machine's own. */
const ownScreen = (sandbox: { os: string | null }) => !!sandbox.os && sandbox.os !== 'linux'

/**
 * The viewer's own "medium" picture (KasmVNC 1.5.2, app/ui.js), at up to 60
 * frames a second: its presets hold that one to 24, and only "custom" (10)
 * takes a rate, along with each of the preset's values.
 */
const PICTURE = {
  video_quality: '10',
  framerate_image_mode: '60',
  framerate_streaming_mode: '60',
  jpeg_video_quality: '7',
  webp_video_quality: '7',
  dynamic_quality_min: '4',
  dynamic_quality_max: '9',
  treat_lossless: '7',
  max_video_resolution_x: '960',
  max_video_resolution_y: '540',
  video_time: '5',
  video_area: '65',
  video_scaling: '0',
  video_out_time: '3',
}

/**
 * And its video, which it picks itself where there is any. The quality is
 * x264's CRF counted down from 51, so 18: text stays sharp, where the viewer's
 * own 43 sends far more for no visible gain. A whole picture once in 60 frames.
 */
const VIDEO = { video_stream_quality: '33', gop: '60' }

/** The viewer's settings, as URL parameters. */
const viewerParams = (prefix: string) =>
  new URLSearchParams({
    autoconnect: '1',
    path: `${prefix.slice(1)}/websockify`,
    // The screen takes the panel's size: crisp, nothing scaled.
    resize: 'remote',
    // Framed viewers hand the clipboard to the page by default; let it reach
    // the desktop directly (browsers that allow reading it sync it as you go).
    clipboard_up: '1',
    clipboard_down: '1',
    clipboard_seamless: '1',
    enable_webp: '1',
    ...PICTURE,
    ...VIDEO,
    // Minutes without input before it lets go of the stream.
    idle_disconnect: '480',
  })

/** How long opening the desktop waits to know if there's a way straight to it. It's found out meanwhile, for the next time. */
const DIRECT_WAIT_MS = 2000

/**
 * The desktop's stream straight from the sandbox's daemon, a WebSocket, or null when there's no way to it
 * (or none known yet). `meanwhile`: what's waited for anyway, before the time given to finding one starts.
 */
const directStream = async (userId: string, sandboxId: string, meanwhile: Promise<unknown> = Promise.resolve()) => {
  const daemon = daemonStatus(sandboxId)
  if (!daemon.connected || !daemon.terminalPort) return null
  try {
    const [base, link] = await Promise.all([
      Promise.race([
        getSandboxBrowserUrl(userId, sandboxId, daemon.terminalPort),
        meanwhile.catch(() => {}).then(() => new Promise<null>((resolve) => setTimeout(resolve, DIRECT_WAIT_MS, null))),
      ]),
      callDaemon(
        sandboxId,
        'desktop.link',
        { port: DESKTOP_PORT, authorization: desktopAuthorization(sandboxId), ttlMs: LINK_TTL_MS },
        { timeoutMs: 5000 },
      ),
    ])
    return base && daemonSocketUrl(base, link.path)
  } catch {
    // An older daemon, or a provider that wouldn't say: through core, as ever.
    return null
  }
}

/** Starts finding out if there's a way straight to the sandbox, so it's likely known once the desktop is up. */
const lookForDirect = (userId: string, sandboxId: string) => {
  const { connected, terminalPort } = daemonStatus(sandboxId)
  if (connected && terminalPort) void getSandboxBrowserUrl(userId, sandboxId, terminalPort).catch(() => {})
}

/**
 * Where to time the two ways a desktop's stream can take. A provider can send
 * everyone through one place, far from both the sandbox and the person: then
 * it's quicker through here.
 */
const echoes = (stream: string, link: string): DesktopSession['echo'] => {
  const direct = new URL(stream)
  direct.pathname = `${direct.pathname.slice(0, direct.pathname.lastIndexOf(DAEMON_DESKTOP_PATH))}${DAEMON_ECHO_PATH}`
  const lunal = new URL(`${link}${ECHO_PATH}`)
  lunal.protocol = lunal.protocol === 'https:' ? 'wss:' : 'ws:'
  return { direct: direct.toString(), lunal: lunal.toString() }
}

/** KasmVNC's viewer's settings for a stream. */
const kasmParams = (stream: string) => {
  const url = new URL(stream)
  const secure = url.protocol === 'wss:'
  return {
    host: url.hostname,
    port: url.port || (secure ? '443' : '80'),
    encrypt: secure ? '1' : '0',
    path: `${url.pathname}${url.search}`.slice(1),
  }
}

/** Lunal's wallpaper and logo for the desktop, read once. */
let brandFiles: Promise<{ name: string; base64: string }[]> | null = null
const BRAND_FILES = ['wallpaper.jpg', 'logo.png']
const readBrandFiles = () =>
  (brandFiles ??= Promise.all(
    BRAND_FILES.map(async (name) => ({
      name,
      base64: (await readFile(new URL(`../../assets/desktop-${name}`, import.meta.url))).toString('base64'),
    })),
  ).catch((error) => {
    brandFiles = null
    throw error
  }))

/** Sandboxes that have the wallpaper and logo. */
const branded = new Set<string>()
const MAX_BRANDED = 10_000

/** Copies the wallpaper and logo into the sandbox, while its desktop starts. Without them it keeps its gradient. */
const copyBrandFiles = async (userId: string, sandboxId: string) => {
  if (branded.has(sandboxId)) return
  const write = (name: string, base64: string) =>
    callSandbox(userId, sandboxId, 'fs.write', { path: `${DIR}/brand/${name}`, base64 }, { timeoutMs: 30_000 })
  try {
    await Promise.all((await readBrandFiles()).map(({ name, base64 }) => write(name, base64)))
    // Both whole: the start script takes them from here.
    await write('ready', '')
    if (branded.size >= MAX_BRANDED) branded.clear()
    branded.add(sandboxId)
  } catch (error) {
    console.warn('Desktop brand files not copied:', errorReason(error))
  }
}

/** Desktops being started, by sandbox: the user and an agent asking at once share one start. */
const starting = new Map<string, Promise<{ page: string }>>()

/**
 * Installs what's missing and gets the sandbox's desktop running, at the size
 * it'll be watched at. Quick when it already is. Gives the path of its viewer's
 * page: core's own copy, or the sandbox's when that's another version.
 */
const bringUp = (userId: string, sandboxId: string, size = DEFAULT_SIZE) => {
  const inflight = starting.get(sandboxId)
  if (inflight) return inflight
  const job = (async () => {
    void copyBrandFiles(userId, sandboxId)
    const started = await exec(userId, sandboxId, startCommand(size), START_TIMEOUT_MS, { [PASSWORD_VAR]: desktopPassword(sandboxId) })
    const ready = /^READY ?([0-9a-f]*)$/m.exec(started.stdout)
    if (started.exitCode !== 0 || !ready) {
      throw new HttpError(502, 'desktop_failed', (started.stderr || started.stdout).trim().slice(-600) || "Couldn't start the desktop.")
    }
    return { page: ready[1] === VIEWER_SHA256 ? VIEWER_PAGE : '/vnc.html' }
  })().finally(() => starting.delete(sandboxId))
  starting.set(sandboxId, job)
  return job
}

/** Until windows can be opened and moved: the screen is up before what manages them. An agent acts at once. */
const SESSION_UP = `for i in $(seq 200); do pgrep -x xfwm4 >/dev/null 2>&1 && pgrep -x xfce4-panel >/dev/null 2>&1 && break; sleep 0.05; done`

/** Starts a sandbox's desktop when an agent in it asks (its desktop tools, in the daemon). */
export const serveAgentDesktops = () =>
  onDaemonEvent('desktop.start', (sandboxId, data) => {
    const id = (data as { id?: unknown } | null)?.id
    if (typeof id !== 'string' || !id || id.length > 64) return
    void (async () => {
      const sandbox = await prisma.sandbox.findUniqueOrThrow({ where: { id: sandboxId }, select: { userId: true } })
      await bringUp(sandbox.userId, sandboxId)
      await exec(sandbox.userId, sandboxId, SESSION_UP, 15_000)
    })().then(
      () => notifyDaemon(sandboxId, 'desktop.started', { id }),
      (error: unknown) => {
        const reason = error instanceof HttpError ? error.message : "Couldn't start the desktop."
        if (!(error instanceof HttpError)) console.warn('[desktop] agent start failed', sandboxId, errorReason(error))
        notifyDaemon(sandboxId, 'desktop.started', { id, error: reason })
      },
    )
  })

/** Gets a Windows sandbox's own screen streaming. 'soon' while what it needs downloads, 'no' when it can't be. */
const bringUpScreen = async (userId: string, sandboxId: string): Promise<'ready' | 'soon' | 'no'> => {
  let soon = false
  try {
    const started = await runScreen(userId, sandboxId)
    if (started.stdout.includes('READY')) return 'ready'
    soon = started.stdout.includes(SCREEN_DOWNLOADING)
    console.log('[desktop] windows screen not up', sandboxId, (started.stdout || started.stderr).trim().slice(-600))
  } catch (error) {
    console.warn('[desktop] windows screen failed', sandboxId, errorReason(error))
  }
  // Still downloading, or a sandbox from before it was: ready for a later start.
  void prepareScreen(sandboxId).catch(() => {})
  return soon ? 'soon' : 'no'
}

/** The link to a Windows sandbox's own screen, in our viewer, once it's streaming. */
const windowsScreen = async (userId: string, sandboxId: string): Promise<DesktopSession | 'soon' | 'no'> => {
  lookForDirect(userId, sandboxId)
  const up = await bringUpScreen(userId, sandboxId)
  if (up !== 'ready') return up
  const link = `${previewOrigin(sandboxId, DESKTOP_PORT)}${desktopLinkPrefix(userId, sandboxId)}`
  const url = `${link}/`
  const direct = await directStream(userId, sandboxId)
  return { url, ...(direct && { directUrl: `${url}?${new URLSearchParams({ direct })}`, echo: echoes(direct, link) }) }
}

/**
 * For a page showing a Windows screen in its provider's viewer meanwhile
 * (`soon`): the link to it in ours, or null when it isn't ready yet.
 */
export const readyScreen = async (userId: string, taskId: string) => {
  const sandbox = await liveSandbox(userId, taskId)
  if (sandbox.os !== 'windows') return null
  const session = await windowsScreen(userId, sandbox.id)
  return typeof session === 'string' ? null : session
}

export interface DesktopOptions {
  /** The caller can show a Windows screen in our viewer (it takes a browser that decodes video itself); without it, that comes in the provider's. */
  video?: boolean
  /** How large it'll be shown. */
  size?: ScreenSize
}

/** Starts the task's desktop if needed and returns the link to its viewer. */
export const startDesktop = async (
  userId: string,
  taskId: string,
  { video = false, size }: DesktopOptions = {},
): Promise<DesktopSession> => {
  const sandbox = await liveSandbox(userId, taskId)
  if (ownScreen(sandbox)) {
    const own = video && sandbox.os === 'windows' ? await windowsScreen(userId, sandbox.id) : 'no'
    if (typeof own !== 'string') return own
    return { url: await getSandboxScreen(userId, sandbox.id, SCREEN_LINK_MS), hosted: true, ...(own === 'soon' && { soon: true }) }
  }
  const up = bringUp(userId, sandbox.id, size)
  // Asked for meanwhile, unless the sandbox has to wake first: the way straight to it is there before the desktop is.
  const early = daemonStatus(sandbox.id).connected ? directStream(userId, sandbox.id, up) : null
  const { page } = await up
  const prefix = desktopLinkPrefix(userId, sandbox.id)
  const viewer = `${previewOrigin(sandbox.id, DESKTOP_PORT)}${prefix}${page}`
  const params = viewerParams(prefix)
  const url = `${viewer}?${params}`
  const direct = await (early ?? directStream(userId, sandbox.id))
  if (!direct) return { url }
  for (const [name, value] of Object.entries(kasmParams(direct))) params.set(name, value)
  return { url, directUrl: `${viewer}?${params}`, echo: echoes(direct, `${previewOrigin(sandbox.id, DESKTOP_PORT)}${prefix}`) }
}

/**
 * Someone is looking at a task's desktop page with the desktop off: started
 * for them, so it's there the moment they turn it on. Only in a sandbox that's
 * up, unless they just opened the page (`wake`): then a Linux one that was
 * paused or saved comes back, as it does for the files. A Mac or a Windows
 * machine costs more than its time. Null when it isn't to be.
 */
export const prepareDesktop = async (
  userId: string,
  taskId: string,
  user: { prepareAhead: boolean },
  { wake = false, ...options }: DesktopOptions & { wake?: boolean } = {},
) => {
  if (!user.prepareAhead) return null
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (!task?.sandbox || task.archivedAt) return null
  const up = task.sandbox.status === 'RUNNING' && daemonStatus(task.sandbox.id).connected
  if (!up && (!wake || ownScreen(task.sandbox))) return null
  return startDesktop(userId, taskId, options)
}

/**
 * Someone is on the task's desktop, says the page showing it: the only word of
 * it for a Mac, whose screen comes from its provider. Never brings a sandbox back.
 */
export const desktopInUse = async (userId: string, taskId: string) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (task?.sandbox?.status === 'RUNNING') (await sandboxToucher(userId, task.sandbox.id))()
}

/**
 * Shuts the desktop down: the browser, the session and everything open on it,
 * then the screen. The next start begins fresh. A Windows or macOS one stays
 * on, as it's the machine's: its links end.
 */
export const stopDesktop = async (userId: string, taskId: string) => {
  const sandbox = await liveSandbox(userId, taskId)
  if (ownScreen(sandbox)) {
    if (sandbox.os === 'windows') await exec(userId, sandbox.id, STOP_SCREEN, 30_000)
    return endSandboxScreen(userId, sandbox.id)
  }
  const result = await exec(
    userId,
    sandbox.id,
    `D=${DIR}
# The bracket keeps pkill -f from matching this script's own text.
pkill -f -- "--user-data-dir=$D/chromiu[m]" 2>/dev/null
for p in xfce4-session xfce4-panel xfdesktop xfwm4 xfsettingsd xfconfd xfce4-notifyd xfce4-terminal Thunar mousepad; do pkill -x $p 2>/dev/null; done
[ -f $D/xvnc.pid ] && kill "$(cat $D/xvnc.pid)" 2>/dev/null
pkill -x Xvnc 2>/dev/null
for i in $(seq 30); do pgrep -x Xvnc >/dev/null 2>&1 || break; sleep 0.1; done
pkill -9 -x Xvnc 2>/dev/null
rm -f $D/*.pid /tmp/.X${DISPLAY.slice(1)}-lock /tmp/.X11-unix/X${DISPLAY.slice(1)}
exit 0`,
    30_000,
  )
  if (result.exitCode !== 0) throw new HttpError(502, 'desktop_failed', "Couldn't stop the desktop.")
}

// ---- Agent computer use: screenshots and input, through plain commands ----

const linuxOnly = (sandbox: { os: string | null }) => {
  if (ownScreen(sandbox)) throw new HttpError(400, 'desktop_unsupported', 'This works on Linux sandboxes only.')
}

const onDisplay = (command: string) => `export DISPLAY=${DISPLAY}; ${command}`

const ensureDesktopRunning = async (userId: string, sandboxId: string) => {
  const check = await exec(userId, sandboxId, onDisplay('xdpyinfo >/dev/null 2>&1 && echo UP'), 15_000)
  if (!check.stdout.includes('UP')) throw conflict('desktop_not_running', 'Start the desktop first.')
}

/** A JPEG of the whole screen, base64, with the screen's size (the viewer may have resized it). */
export const desktopScreenshot = async (userId: string, taskId: string) => {
  const sandbox = await liveSandbox(userId, taskId)
  linuxOnly(sandbox)
  await ensureDesktopRunning(userId, sandbox.id)
  // Written to a file and read back: a screenshot can be bigger than a command's output may be.
  const file = `${DIR}/screenshot-${randomUUID()}.jpg`
  const shot = await exec(
    userId,
    sandbox.id,
    onDisplay(`xdpyinfo | awk '/dimensions:/ {print $2; exit}' && import -window root -quality 70 jpg:${file}`),
    30_000,
  )
  const [width, height] = shot.stdout.trim().split('x').map(Number)
  const read = shot.exitCode === 0 ? await callSandbox(userId, sandbox.id, 'fs.read', { path: file, maxBytes: 10 * 1024 * 1024 }) : null
  void exec(userId, sandbox.id, `rm -f ${file}`, 10_000).catch(() => {})
  const base64 = read?.type === 'file' && !read.tooLarge ? read.base64 : ''
  if (!base64 || !width || !height) throw new HttpError(502, 'screenshot_failed', "Couldn't take a screenshot.")
  return { mime: 'image/jpeg', base64, width, height }
}

export const desktopAction = async (userId: string, taskId: string, action: DesktopAction) => {
  const sandbox = await liveSandbox(userId, taskId)
  linuxOnly(sandbox)
  const result = await exec(userId, sandbox.id, onDisplay(`xdotool ${xdotoolArgs(action).map(shellQuote).join(' ')}`), 30_000)
  if (result.exitCode !== 0) {
    const reason = (result.stderr || result.stdout).trim()
    if (/Can't open display|cannot open display/i.test(reason)) throw conflict('desktop_not_running', 'Start the desktop first.')
    throw new HttpError(400, 'action_failed', reason.slice(-300) || 'The action failed.')
  }
}
