import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Button from '@/components/ui/Button'
import ChipSelect from '@/components/tasks/ChipSelect'
import { toast } from '@/lib/toast'
import { IconBug, IconChevronRight, IconGlobe, IconInfo, IconOpen, IconReload, IconRotate } from '@/icons'
import type { Task } from '@/hooks/useTasks'
import api from '@/lib/api'
import { parseAddress } from '@/lib/localAddress'
import { apiErrorMessage } from '@/lib/apiError'
import { storage } from '@/lib/storage'

type Devtools = { token: string; uiVersion: string }
type Page = { address: string; url: string; devtools: Devtools | null }

/** Viewport sizes in CSS pixels. The frame is the viewport, so media queries see these. */
const DEVICES = [
  { id: 'iphone-se', label: 'iPhone SE', width: 375, height: 667 },
  { id: 'iphone-15', label: 'iPhone 15', width: 393, height: 852 },
  { id: 'iphone-15-pro-max', label: 'iPhone 15 Pro Max', width: 430, height: 932 },
  { id: 'pixel-8', label: 'Pixel 8', width: 412, height: 915 },
  { id: 'galaxy-s24', label: 'Galaxy S24', width: 360, height: 780 },
  { id: 'ipad-mini', label: 'iPad Mini', width: 768, height: 1024 },
  { id: 'ipad-air', label: 'iPad Air', width: 820, height: 1180 },
  { id: 'ipad-pro', label: 'iPad Pro 12.9"', width: 1024, height: 1366 },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800 },
] as const
type DeviceId = (typeof DEVICES)[number]['id']
/** A device, or any size (dragged or typed). */
type Dimensions = DeviceId | 'responsive'
/** Fit to the panel, or a fixed zoom. */
type Zoom = 'fit' | number
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5]
const MIN_SIZE = 50
const MAX_SIZE = 4000
const clampSize = (value: number) => Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, value)))
/** Space kept around the device so its edges show. */
const STAGE_PADDING = 24
/** Messages to and from our patched DevTools device button (see devtools-service.ts). */
const FROM_DEVTOOLS = 'lunal-devtools'
const TO_DEVTOOLS = 'lunal'

/** Where DevTools sits next to the page, as picked in its ⋮ › Dock side menu. */
type DockSide = 'bottom' | 'right' | 'left'
const DOCK_SIDES: readonly string[] = ['bottom', 'right', 'left']
const DOCK_KEY = 'lunal.devtools.dock'
/** DevTools' share of the split, as a fraction. */
const MIN_SPLIT = 0.15
const MAX_SPLIT = 0.85

/** The site's /favicon.ico, the way browsers look for one by default. */
const faviconOf = (url: string) => {
  try {
    return new URL('/favicon.ico', url).href
  } catch {
    return null
  }
}

/** Absolute …/api base, from the same setting the REST client uses. */
const apiBase = () => {
  const base = import.meta.env.VITE_API_URL || '/api'
  return (base.startsWith('http') ? base : `${location.origin}${base}`).replace(/\/$/, '')
}

type Target = { id: string; url: string; title: string; connectedAt: number }

/**
 * Chii's DevTools, attached to the newest page connected under the task's
 * token. Re-attaches when the page reloads. Its device button drives the
 * browser's device mode above, and follows it.
 */
function DevtoolsPanel({
  devtools: { token, uiVersion },
  deviceMode,
  onDeviceModeChange,
  onDockSideChange,
  onClose,
}: {
  devtools: Devtools
  deviceMode: boolean
  onDeviceModeChange: (enabled: boolean) => void
  onDockSideChange: (side: DockSide) => void
  onClose: () => void
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [target, setTarget] = useState<Target | null>(null)
  /** This panel's own connection id. */
  const [clientId] = useState(() => crypto.randomUUID().slice(0, 8))
  useEffect(() => {
    let stopped = false
    const poll = async () => {
      try {
        const response = await fetch(`${apiBase()}/devtools/${token}/targets`, { cache: 'no-store' })
        const { data } = (await response.json()) as { data: Target[] }
        if (!stopped) setTarget(data[0] ?? null)
      } catch {
        // Try again on the next tick.
      }
    }
    void poll()
    const timer = setInterval(poll, 1500)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [token])

  // DevTools' device button, dock side menu and close button act through us.
  const handlers = useRef({ deviceMode, onDeviceModeChange, onDockSideChange, onClose })
  useEffect(() => {
    handlers.current = { deviceMode, onDeviceModeChange, onDockSideChange, onClose }
  })
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current
      const data = event.data as { source?: string; type?: string; enabled?: boolean; side?: string } | null
      if (!frame || event.source !== frame.contentWindow || data?.source !== FROM_DEVTOOLS) return
      if (data.type === 'device-mode') handlers.current.onDeviceModeChange(!!data.enabled)
      else if (data.type === 'close') handlers.current.onClose()
      else if (data.type === 'dock-side' && data.side === 'undocked') {
        // A window of its own: same DevTools, then put this panel's setting
        // back so it doesn't undock again next time, and close the panel.
        window.open(frame.src, '_blank', 'popup,width=1100,height=720')
        frame.contentWindow?.postMessage({ source: TO_DEVTOOLS, type: 'dock-side', side: 'bottom' }, '*')
        handlers.current.onClose()
      } else if (data.type === 'dock-side' && DOCK_SIDES.includes(data.side ?? '')) {
        handlers.current.onDockSideChange(data.side as DockSide)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // And shows it pressed when device mode changes here.
  const syncButton = () =>
    frameRef.current?.contentWindow?.postMessage({ source: TO_DEVTOOLS, type: 'device-mode', enabled: handlers.current.deviceMode }, '*')
  useEffect(syncButton, [deviceMode])

  if (!target) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-fg-muted">
        Waiting for the page to connect… Reload the preview if it was already open.
      </div>
    )
  }
  const base = new URL(`${apiBase()}/devtools`)
  const socket = `${base.host}${base.pathname}/${token}/client/${clientId}?target=${target.id}`
  const key = base.protocol === 'https:' ? 'wss' : 'ws'
  return (
    <iframe
      ref={frameRef}
      // A reload reconnects the page; start DevTools fresh with it.
      key={`${target.id}:${target.connectedAt}`}
      // Versioned path: a new Chii or patch is never served from a stale cache.
      src={`${base.href}/ui/${uiVersion}/chii_app.html?${key}=${encodeURIComponent(socket)}&rtc=false`}
      onLoad={(event) => {
        const frame = event.currentTarget
        setTimeout(() => {
          if (frameRef.current === frame) syncButton()
        }, 500)
      }}
      title="DevTools"
      className="size-full border-0"
    />
  )
}

/**
 * A browser for servers running in the task's sandbox: type `localhost:3000`
 * and the page loads here through the provider's preview link for that port.
 */
export default function BrowserView({
  task,
  initialAddress,
  open,
  onTabInfo,
}: {
  task: Task
  /** What the tab had open last time: loaded again. */
  initialAddress?: string | null
  /** An address to open, from a link in the chat; a new nonce opens it again. */
  open?: { address: string; nonce: number } | null
  /** What its tab shows: the page's title (or address) and favicon. */
  onTabInfo?: (info: { label: string; icon: string | null; address: string }) => void
}) {
  const sandboxId = task.sandbox?.id
  const [devtoolsOpen, setDevtoolsOpen] = useState(false)
  /** Device mode: the page shown at a phone or tablet size instead of filling the panel. */
  const [deviceMode, setDeviceMode] = useState(false)
  const [dimensions, setDimensions] = useState<Dimensions>('iphone-15')
  const [landscape, setLandscape] = useState(false)
  /** The size in Responsive. */
  const [custom, setCustom] = useState({ width: 400, height: 800 })
  const [zoom, setZoom] = useState<Zoom>('fit')
  /** Dragging the page's edge: covers the frame so it doesn't swallow the pointer. */
  const [resizing, setResizing] = useState<'x' | 'y' | 'xy' | null>(null)
  // Opens where it was last docked (on the right at first), so it doesn't jump once DevTools reports its side.
  const [dockSide, setDockSide] = useState<DockSide>(() => {
    const saved = storage.get(DOCK_KEY)
    return saved && DOCK_SIDES.includes(saved) ? (saved as DockSide) : 'right'
  })
  const [split, setSplit] = useState(0.42)
  const [dragging, setDragging] = useState(false)
  const splitRef = useRef<HTMLDivElement>(null)
  const vertical = dockSide !== 'bottom'

  /** Dragging the divider resizes DevTools. */
  const onDividerDown = (event: React.PointerEvent) => {
    event.preventDefault()
    const container = splitRef.current
    if (!container) return
    setDragging(true)
    const move = (moveEvent: PointerEvent) => {
      const box = container.getBoundingClientRect()
      const fraction =
        dockSide === 'bottom'
          ? (box.bottom - moveEvent.clientY) / box.height
          : dockSide === 'right'
            ? (box.right - moveEvent.clientX) / box.width
            : (moveEvent.clientX - box.left) / box.width
      setSplit(Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, fraction)))
    }
    const up = () => {
      setDragging(false)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const [address, setAddress] = useState(initialAddress ?? 'localhost:3000')
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(false)
  /** Bumped to reload the frame. */
  const [reloads, setReloads] = useState(0)
  /** The page itself is loading (after the preview link is ready). */
  const [frameLoading, setFrameLoading] = useState(false)
  /** Typing in the address bar: shown plain instead of host-and-path. */
  const [editing, setEditing] = useState(false)
  /** Whether the page can go back or forward, as it reports. */
  const [nav, setNav] = useState({ back: false, forward: false })
  const navigate = (action: 'back' | 'forward') => pageRef.current?.contentWindow?.postMessage({ source: 'lunal-browser', action }, '*')

  const device = DEVICES.find((item) => item.id === dimensions)
  const viewport = !device
    ? custom
    : landscape
      ? { width: device.height, height: device.width }
      : { width: device.width, height: device.height }
  /** Any size: switches to Responsive, like typing or dragging in Chrome's device toolbar. */
  const resizeTo = (width: number, height: number) => {
    setCustom({ width: clampSize(width), height: clampSize(height) })
    setDimensions('responsive')
    setLandscape(false)
  }
  const chooseDimensions = (next: Dimensions) => {
    if (next === 'responsive') resizeTo(viewport.width, viewport.height)
    else setDimensions(next)
  }
  const rotate = () => (device ? setLandscape((value) => !value) : setCustom({ width: custom.height, height: custom.width }))

  // Fit the device in the panel: shrink it (never enlarge) to the space left.
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = stageRef.current
    if (!element) return
    const measure = () => setStageSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const fitScale = Math.min(
    1,
    Math.max(0.1, (stageSize.width - STAGE_PADDING * 2) / viewport.width),
    Math.max(0.1, (stageSize.height - STAGE_PADDING * 2) / viewport.height),
  )
  const scale = zoom === 'fit' ? fitScale : zoom
  // Where the page sits on the stage: centered across, from the top; scrolls when zoomed past the panel.
  const shown = { width: viewport.width * scale, height: viewport.height * scale }
  const pageLeft = Math.max(STAGE_PADDING, (stageSize.width - shown.width) / 2)

  /** Drags an edge of the page in Responsive. It's centered, so a side moves half as far as the width changes. */
  const startResize = (axis: 'x' | 'y' | 'xy') => (event: React.PointerEvent) => {
    event.preventDefault()
    const start = { x: event.clientX, y: event.clientY, width: viewport.width, height: viewport.height, scale }
    setResizing(axis)
    const move = (moved: PointerEvent) =>
      resizeTo(
        axis === 'y' ? start.width : start.width + ((moved.clientX - start.x) * 2) / start.scale,
        axis === 'x' ? start.height : start.height + (moved.clientY - start.y) / start.scale,
      )
    const up = () => {
      setResizing(null)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  /** The address that couldn't be loaded again when the page opened: said in the tab, not in a toast. */
  const [notRestored, setNotRestored] = useState<string | null>(null)

  const go = async (to = address, restoring = false) => {
    const target = parseAddress(to)
    if (!target) return void toast.error('Enter a local address, like localhost:3000 or just 3000.')
    if (!sandboxId) return void toast.error('This task has no sandbox yet. Send a message to start one.')
    setLoading(true)
    setNotRestored(null)
    try {
      const preview = (await api.post(`/tasks/${task.id}/preview`, { port: target.port })).data.data as {
        url: string
        devtools: Devtools | null
      }
      const display = `localhost:${target.port}${target.path === '/' ? '' : target.path}`
      setAddress(display)
      const url = `${preview.url.replace(/\/$/, '')}${target.path}`
      onTabInfo?.({ label: display, icon: faviconOf(url), address: display })
      setPage({ address: display, url: `${preview.url.replace(/\/$/, '')}${target.path}`, devtools: preview.devtools })
      setFrameLoading(true)
      setReloads((value) => value + 1)
    } catch (cause) {
      if (restoring) setNotRestored(to)
      else toast.error(apiErrorMessage(cause, "Couldn't open a preview for that port."))
    } finally {
      setLoading(false)
    }
  }

  // The page's title, favicon and address, from the script our preview
  // gateway adds to each page (it's on another origin: we can't read it).
  const pageRef = useRef<HTMLIFrameElement>(null)
  const tabInfo = useRef(onTabInfo)
  useEffect(() => {
    tabInfo.current = onTabInfo
  })
  useEffect(() => {
    if (!page) return
    const port = page.address.match(/^localhost:(\d+)/)?.[1]
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        source?: string
        title?: unknown
        icon?: unknown
        path?: unknown
        back?: unknown
        forward?: unknown
      } | null
      if (event.source !== pageRef.current?.contentWindow || data?.source !== 'lunal-preview') return
      const path = typeof data.path === 'string' ? data.path : '/'
      const address = `localhost:${port}${path === '/' ? '' : path}`
      const title = typeof data.title === 'string' ? data.title.trim().slice(0, 200) : ''
      const icon = typeof data.icon === 'string' && /^(https?:|data:image\/)/.test(data.icon) ? data.icon : faviconOf(page.url)
      tabInfo.current?.({ label: title || address, icon, address })
      setNav({ back: data.back === true, forward: data.forward === true })
      // An app's own navigation shows in the address bar, unless you're typing there.
      if (port && document.activeElement?.getAttribute('aria-label') !== 'Address') setAddress(address)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [page])

  // Back on the page it had open, unless a link was just clicked for this tab.
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || !initialAddress || open || !sandboxId) return
    restored.current = true
    void go(initialAddress, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, [])

  // A link clicked in the chat.
  const opened = useRef<number | null>(null)
  useEffect(() => {
    if (!open || opened.current === open.nonce) return
    opened.current = open.nonce
    setAddress(open.address)
    void go(open.address)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per request, not when go changes
  }, [open])

  return (
    <div className="flex h-full flex-col bg-background">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          ;(document.activeElement as HTMLElement | null)?.blur()
          void go()
        }}
        className="relative flex h-11 shrink-0 items-center gap-0.5 bg-background px-1.5"
      >
        <ToolbarButton label="Back" onClick={() => navigate('back')} disabled={!page || !nav.back}>
          <IconChevronRight className="rotate-180" />
        </ToolbarButton>
        <ToolbarButton label="Forward" onClick={() => navigate('forward')} disabled={!page || !nav.forward}>
          <IconChevronRight />
        </ToolbarButton>
        <ToolbarButton
          label="Reload"
          onClick={() => {
            setFrameLoading(true)
            setReloads((value) => value + 1)
          }}
          disabled={!page}
        >
          <IconReload />
        </ToolbarButton>

        {/* The omnibox: a box, the host bright and the rest dimmed until you click in. */}
        <label className="group/omnibox mx-1.5 flex h-8 min-w-0 flex-1 cursor-text items-center gap-2 rounded-[6px] bg-wash pr-3 pl-1 transition-colors hover:bg-wash-strong focus-within:bg-wash-strong focus-within:shadow-[inset_0_0_0_var(--hairline)_var(--border-strong)]">
          <span className="flex size-6 shrink-0 items-center justify-center text-fg-muted" title="Preview of a server in the sandbox">
            {page ? <IconInfo className="size-4" /> : <IconGlobe className="size-4" />}
          </span>
          <span className="relative flex min-w-0 flex-1 items-center">
            <input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              onFocus={(event) => {
                setEditing(true)
                event.target.select()
              }}
              onBlur={() => setEditing(false)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                if (page) setAddress(page.address)
                event.currentTarget.blur()
              }}
              spellCheck={false}
              autoComplete="off"
              aria-label="Address"
              placeholder="Search or enter a port, like localhost:3000"
              className={`w-full min-w-0 bg-transparent text-[13.5px] outline-none placeholder:text-fg-faint focus-visible:outline-none ${
                editing || !address ? 'text-foreground' : 'text-transparent'
              }`}
            />
            {!editing && address && (
              <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center truncate text-[13.5px] whitespace-pre">
                <span className="text-foreground">{hostOf(address)}</span>
                <span className="text-fg-muted">{address.slice(hostOf(address).length)}</span>
              </span>
            )}
          </span>
        </label>

        <ToolbarButton
          label={page && !page.devtools ? "DevTools aren't available for this sandbox" : 'DevTools'}
          onClick={() => setDevtoolsOpen((open) => !open)}
          disabled={!page?.devtools}
          pressed={devtoolsOpen && !!page?.devtools}
        >
          <IconBug />
        </ToolbarButton>
        {/* Always there; usable once a page is open. */}
        {page ? (
          <a
            href={page.url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open in a new tab"
            title="Open in a new tab"
            className={TOOLBAR_BUTTON}
          >
            <IconOpen />
          </a>
        ) : (
          <ToolbarButton label="Open in a new tab" onClick={() => {}} disabled>
            <IconOpen />
          </ToolbarButton>
        )}

        {/* Loading: a thin bar sweeping along the bottom edge, like a browser. */}
        {(loading || frameLoading) && (
          <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden">
            <span className="block h-full w-1/4 animate-loading-bar rounded-full bg-info" />
          </span>
        )}
      </form>

      <div
        ref={splitRef}
        className={`relative flex min-h-0 flex-1 ${vertical ? (dockSide === 'left' ? 'flex-row-reverse' : 'flex-row') : 'flex-col'}`}
      >
        {/* Frames swallow pointer events: cover them while the divider is dragged. */}
        {dragging && <div className={`absolute inset-0 z-10 ${vertical ? 'cursor-col-resize' : 'cursor-row-resize'}`} />}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {deviceMode && (
            <DeviceBar
              dimensions={dimensions}
              onDimensions={chooseDimensions}
              width={viewport.width}
              height={viewport.height}
              onSize={resizeTo}
              onRotate={rotate}
              zoom={zoom}
              onZoom={setZoom}
              fitScale={fitScale}
            />
          )}

          <div ref={stageRef} className={`relative min-h-0 flex-1 ${deviceMode ? 'overflow-auto bg-tray' : 'overflow-hidden'}`}>
            {resizing && (
              <div
                className={`fixed inset-0 z-50 ${resizing === 'x' ? 'cursor-ew-resize' : resizing === 'y' ? 'cursor-ns-resize' : 'cursor-nwse-resize'}`}
              />
            )}
            {deviceMode && page && (
              <>
                {/* Gives the stage its scroll size when zoomed past the panel. */}
                <div aria-hidden style={{ width: pageLeft + shown.width + STAGE_PADDING, height: shown.height + STAGE_PADDING * 2 }} />
                {!device && (
                  <>
                    <ResizeHandle
                      axis="x"
                      onPointerDown={startResize('x')}
                      style={{ left: pageLeft + shown.width, top: STAGE_PADDING, height: shown.height }}
                    />
                    <ResizeHandle
                      axis="y"
                      onPointerDown={startResize('y')}
                      style={{ left: pageLeft, top: STAGE_PADDING + shown.height, width: shown.width }}
                    />
                    <ResizeHandle
                      axis="xy"
                      onPointerDown={startResize('xy')}
                      style={{ left: pageLeft + shown.width, top: STAGE_PADDING + shown.height }}
                    />
                  </>
                )}
              </>
            )}
            {page ? (
              // Same element in both modes, only resized, so switching never reloads the page.
              <div
                className="absolute"
                style={
                  deviceMode
                    ? {
                        left: pageLeft,
                        top: STAGE_PADDING,
                        width: viewport.width,
                        height: viewport.height,
                        transform: `scale(${scale})`,
                        transformOrigin: 'top left',
                      }
                    : { inset: 0 }
                }
              >
                <iframe
                  ref={pageRef}
                  key={reloads}
                  src={page.url}
                  onLoad={() => setFrameLoading(false)}
                  title={page.address}
                  // The preview runs on its own origin, never ours, so it can't reach Lunal.
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
                  allow="clipboard-read; clipboard-write"
                  className={`size-full border-0 bg-white ${deviceMode ? 'shadow-popover' : ''}`}
                />
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-fg-subtle select-none">
                <IconGlobe className="size-14 text-fg-faint opacity-70 [&_[stroke-width]]:[stroke-width:1]" />
                <div className="flex flex-col gap-1">
                  <p className="text-[15px] font-medium text-fg-muted">
                    {notRestored ? `Couldn’t open ${hostOf(notRestored)}` : 'No page open'}
                  </p>
                  <p className="text-[12px]">
                    {notRestored ? 'The sandbox may still be waking up' : 'Start a dev server in the Terminal, then open its address above'}
                  </p>
                </div>
                {notRestored && (
                  <Button size="sm" onClick={() => void go(notRestored)}>
                    Try again
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {devtoolsOpen && page?.devtools && (
          <>
            <div
              role="separator"
              aria-orientation={vertical ? 'vertical' : 'horizontal'}
              aria-label="Resize DevTools"
              onPointerDown={onDividerDown}
              className={`shrink-0 transition-colors duration-150 hover:bg-border-strong ${
                vertical ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'
              } ${dragging ? 'bg-border-strong' : 'bg-border'}`}
            />
            <div className="min-h-0 min-w-0 shrink-0" style={vertical ? { width: `${split * 100}%` } : { height: `${split * 100}%` }}>
              <DevtoolsPanel
                devtools={page.devtools}
                deviceMode={deviceMode}
                onDeviceModeChange={setDeviceMode}
                onDockSideChange={(side) => {
                  storage.set(DOCK_KEY, side)
                  setDockSide(side)
                }}
                onClose={() => setDevtoolsOpen(false)}
              />
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** Device mode's toolbar: dimensions, size, zoom, rotate. */
function DeviceBar({
  dimensions,
  onDimensions,
  width,
  height,
  onSize,
  onRotate,
  zoom,
  onZoom,
  fitScale,
}: {
  dimensions: Dimensions
  onDimensions: (value: Dimensions) => void
  width: number
  height: number
  onSize: (width: number, height: number) => void
  onRotate: () => void
  zoom: Zoom
  onZoom: (zoom: Zoom) => void
  fitScale: number
}) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-center gap-1 overflow-x-auto border-b border-border px-2 text-[12.5px] whitespace-nowrap text-fg-muted">
      <ChipSelect<Dimensions>
        label="Dimensions"
        value={dimensions}
        onChange={onDimensions}
        menuWidth="w-60"
        options={[
          { value: 'responsive', label: 'Responsive', hint: 'any size' },
          ...DEVICES.map((item) => ({ value: item.id, label: item.label, hint: `${item.width} × ${item.height}` })),
        ]}
      />
      <div className="flex items-center gap-0.5">
        <SizeInput label="Width" value={width} onCommit={(value) => onSize(value, height)} />
        <span className="text-fg-faint">×</span>
        <SizeInput label="Height" value={height} onCommit={(value) => onSize(width, value)} />
      </div>
      <span className="mx-1.5 h-4 w-px shrink-0 bg-border" aria-hidden />
      <ChipSelect<string>
        label="Zoom"
        value={String(zoom)}
        onChange={(value) => onZoom(value === 'fit' ? 'fit' : Number(value))}
        menuWidth="w-48"
        options={[
          { value: 'fit', label: `Fit · ${Math.round(fitScale * 100)}%`, hint: 'to window' },
          ...ZOOMS.map((value) => ({ value: String(value), label: `${value * 100}%` })),
        ]}
      />
      <button type="button" onClick={onRotate} aria-label="Rotate" title="Rotate" className="btn btn-ghost btn-xs btn-icon">
        <IconRotate className="size-3.5" />
      </button>
    </div>
  )
}

/** A width or height: typed (Enter or leaving it applies), or nudged with the arrow keys (Shift for 10). */
function SizeInput({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    const next = Number(draft)
    if (draft !== null && Number.isFinite(next) && next > 0) onCommit(next)
    setDraft(null)
  }
  return (
    <input
      aria-label={label}
      title={label}
      inputMode="numeric"
      value={draft ?? String(value)}
      onChange={(event) => setDraft(event.target.value.replace(/[^\d]/g, ''))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        else if (event.key === 'Escape') {
          setDraft(null)
          event.currentTarget.blur()
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault()
          const step = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1)
          setDraft(null)
          onCommit(value + step)
        }
      }}
      className="h-7 w-12 rounded-md bg-transparent px-1 text-center text-[12.5px] text-foreground tabular-nums outline-none transition-colors hover:bg-wash-strong focus:bg-wash-strong focus:ring-1 focus:ring-border-strong"
    />
  )
}

/** A grip on the page's right edge, bottom edge or corner, for dragging its size in Responsive. */
function ResizeHandle({
  axis,
  style,
  onPointerDown,
}: {
  axis: 'x' | 'y' | 'xy'
  style: React.CSSProperties
  onPointerDown: (event: React.PointerEvent) => void
}) {
  const shape = axis === 'x' ? 'w-3 cursor-ew-resize' : axis === 'y' ? 'h-3 cursor-ns-resize' : 'size-3 cursor-nwse-resize'
  return (
    <div
      aria-hidden
      onPointerDown={onPointerDown}
      style={style}
      className={`group absolute z-10 flex touch-none items-center justify-center bg-wash hover:bg-wash-strong ${shape}`}
    >
      {axis !== 'xy' && (
        <span className={`rounded-full bg-fg-faint group-hover:bg-fg-subtle ${axis === 'x' ? 'h-6 w-0.5' : 'h-0.5 w-6'}`} />
      )}
    </div>
  )
}

const TOOLBAR_BUTTON =
  'flex size-8 shrink-0 items-center justify-center rounded-[6px] text-fg-muted transition-colors hover:bg-wash-strong hover:text-foreground disabled:text-fg-faint disabled:hover:bg-transparent aria-pressed:bg-wash-strong aria-pressed:text-foreground [&_svg]:size-[18px]'

function ToolbarButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  pressed?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      className={TOOLBAR_BUTTON}
    >
      {children}
    </button>
  )
}

/** "localhost:3000" of "localhost:3000/docs?x": the part a browser shows bright. */
const hostOf = (address: string) => address.match(/^[^/?#]*/)?.[0] ?? address
