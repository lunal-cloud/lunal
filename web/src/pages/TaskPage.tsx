import { useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'framer-motion'
import { LuArrowDown } from 'react-icons/lu'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import type { FindState } from '@/components/layout/CommandPalette'
import { clearWordHighlights, highlightWords } from '@/lib/searchHighlight'
import { IconArchive, IconArrowUpRight, IconChevronRight, IconError, IconPanelRightOpen, IconPullRequest, IconTerminal } from '@/icons'
import Button, { IconButton } from '@/components/ui/Button'
import { EmptyState, Notice } from '@/components/ui/Card'
import CopyButton from '@/components/ui/CopyButton'
import { buttonClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import Menu, { MenuItem } from '@/components/ui/Menu'
import BranchPicker from '@/components/tasks/BranchPicker'
import { Loading } from '@/components/ui/Spinner'
import AgentSteps from '@/components/tasks/AgentSteps'
import AccessChip from '@/components/tasks/AccessChip'
import RequestCard from '@/components/tasks/run/RequestCard'
import SlackQuotes from '@/components/tasks/SlackQuotes'
import { linkedTaskRequest, taskRequestLink, type TaskRequestLink } from '@/lib/taskRequestLink'
import { preloadFileIcons } from '@/lib/fileIcons'
import UsageButton from '@/components/agents/UsageButton'
import Skeleton from '@/components/ui/Skeleton'
import RunView, { SteerBubble } from '@/components/tasks/run/RunView'
import type { RequestReply, RunState, UserRequest } from '@lunal/shared'
import BrowserView from '@/components/tasks/BrowserView'
import ChatTabs from '@/components/tasks/ChatTabs'
import { OpenInBrowserContext } from '@/components/tasks/openInBrowser'
import { TaskFilesContext } from '@/components/tasks/taskFiles'
import Composer from '@/components/tasks/Composer'
import { SentAttachments, useAttachments, type AttachmentInfo, type AttachmentPayload } from '@/components/tasks/Attachments'
import EditorArea from '@/components/tasks/EditorArea'
import { EntryIcon } from '@/components/tasks/fileBits'
import { useEditorTabs, type OpenOptions } from '@/hooks/useEditorTabs'
import { getActiveEditor } from '@/lib/editorState'
import { quickInput } from '@/lib/quickInput'
import { useCommands } from '@/lib/shortcuts/dispatcher'
import { useShortcutHint } from '@/lib/shortcuts/store'
import { parseTarget } from '@/lib/gitStatus'
import AgentLogo from '@/components/agents/AgentLogo'
import AgentMenu from '@/components/tasks/AgentMenu'
import Markdown from '@/components/tasks/Markdown'
import SidebarResizer from '@/components/tasks/SidebarResizer'
import TaskSidebar from '@/components/tasks/TaskSidebar'
import {
  useCloseChat,
  useCreateChat,
  useRefreshTask,
  useReplyToAgent,
  useSendMessage,
  useStopRun,
  useTask,
  taskFilesKey,
  taskGitKey,
  fileIndexQuery,
  type Task,
  type TaskChat,
  type TaskMessage,
  isPendingChat,
  newChatId,
  useNewChats,
} from '@/hooks/useTasks'
import { EMPTY_PROJECT } from '@/hooks/useEnvironments'
import { useHarnesses } from '@/hooks/useHarnesses'
import { usePrepareMessage } from '@/hooks/usePrepareTask'
import { effortChoices, resolveModel } from '@/hooks/useProviders'
import { useSettings } from '@/hooks/useSettings'
import { useAccessMode } from '@/lib/accessMode'
import { accessPicker, agentPicker } from '@/lib/commandPickers'
import { apiErrorMessage, apiErrorCode } from '@/lib/apiError'
import { type LiveStream, useLivePart, useOpenLiveRun } from '@/lib/liveRun'
import { desktop } from '@/lib/desktop'
import api from '@/lib/api'
import { parseAddress } from '@/lib/localAddress'
import { duration } from '@/lib/time'
import { readSidebarWidth, TASK_SIDEBAR } from '@/lib/sidebarWidth'
import { listsFiles, NO_PANEL, openedPanel, savedPanel, withoutTool, withTool, type PanelTool, type TaskPanel } from '@/lib/taskPanel'
import { addTerminal, adoptShells, endShell, firstTerminals, MAX_TERMINALS, withoutTerminal } from '@/lib/terminalTabs'
import { matches, PHONE } from '@/lib/media'
import { flushLayout, layoutFor, saveLayout, type SavedPage, type SavedTerminals, type TaskLayout } from '@/lib/taskLayout'
import { MenuButton, type ShellContext } from '@/components/layout/AppShell'
import { toast } from '@/lib/toast'
import { confirm } from '@/components/ui/ConfirmDialog'

export default function TaskPage() {
  const { taskId } = useParams()
  const task = useTask(taskId)
  // The file tree's icon map, loading before the tree opens.
  useEffect(preloadFileIcons, [])

  // Phones: the shell leaves the menu button to the task's header, so these show it themselves.
  const phoneBar = (
    <div className="flex h-12 shrink-0 items-center px-2 md:hidden">
      <MenuButton />
    </div>
  )
  if (task.isLoading) {
    return (
      <div className="flex h-full flex-col">
        {phoneBar}
        <Loading className="min-h-0 flex-1" />
      </div>
    )
  }
  if (task.isError || !task.data) {
    const missing = apiErrorCode(task.error) === 'not_found'
    return (
      <div className="flex h-full flex-col">
        {phoneBar}
        <EmptyState
          className="min-h-0 flex-1 justify-center"
          icon={<IconError />}
          title={missing ? 'Task not found' : "Couldn't load this task"}
          description={missing ? "It doesn't exist or was deleted." : 'Refresh the page to try again.'}
        >
          <Link to="/tasks/new" className={buttonClass({ variant: 'primary', size: 'sm' })}>
            Start a new task
          </Link>
        </EmptyState>
      </div>
    )
  }
  // Keyed so switching tasks resets the draft and scroll position.
  return <OpenTask key={task.data.id} task={task.data} fresh={task.isFetchedAfterMount} />
}

/** Opens the task as its page was left, here or on another device. */
function OpenTask({ task, fresh }: { task: Task; /** Loaded since the page opened, not from the cache. */ fresh: boolean }) {
  const { search } = useLocation()
  const requestLink = taskRequestLink(search)
  const [opened, setOpened] = useState(() => layoutFor(task.id, task.layout))
  // Shown from the cache first: if another device changed it since, it opens again as that left it. Only
  // now, not later: a page in use never changes under you.
  const [checked, setChecked] = useState(fresh)
  if (fresh && !checked) {
    setChecked(true)
    const latest = layoutFor(task.id, task.layout)
    if (latest.elsewhere && latest.savedAt > opened.savedAt) setOpened(latest)
  }
  return <TaskView key={`${opened.savedAt}:${requestLink ? search : ''}`} task={task} saved={opened.layout} requestLink={requestLink} />
}

/** Below this width the task's header takes two rows. */
const COMPACT_HEADER_PX = 520

// Loads once someone opens the desktop.
const DesktopView = lazy(() => import('@/components/tasks/DesktopView'))

type BrowserTab = SavedPage
const WIDE = '(min-width: 1024px)'
/** The least the chat keeps of the page beside the panel, on wide screens. */
const CHAT_MIN_PX = 360
/** From this width the panel has room for the editor beside the file list. */
const SPLIT_PX = 680
/** The panel as the task was left. The desktop app has only its diff, desktop and terminals: the rest is the user's own apps'. */
const restorePanel = (saved: TaskLayout): TaskPanel => {
  const panel = openedPanel(saved, matches(WIDE))
  if (!desktop) return panel
  const here = (tool: PanelTool) => (listsFiles(tool) ? 'changes' : tool === 'editor' || tool === 'browser' ? null : tool)
  const tabs = [...new Set(panel.tabs.map(here))].filter((tool) => tool !== null)
  return { open: panel.open, tabs, tool: (panel.tool && here(panel.tool)) ?? tabs[0] ?? null }
}

function TaskView({ task, saved, requestLink }: { task: Task; saved: TaskLayout | null; requestLink: TaskRequestLink | null }) {
  const { sidebarCollapsed } = useOutletContext<ShellContext>()
  const queryClient = useQueryClient()
  const location = useLocation()
  const find = (location.state as FindState | null)?.find
  /** The right panel: everything but the chat, which is always beside it. */
  const [panel, setPanelState] = useState(() => (saved ? restorePanel(saved) : NO_PANEL))
  /** The panel has the whole page, the chat behind it. Until it's shut or the chat is asked for. */
  const [full, setFull] = useState(false)
  /** Wide enough for the editor beside the file list (the desktop app has no editor). */
  const [split, setSplit] = useState(false)
  const splitRef = useRef(false)
  const editorShown = panel.open && (panel.tool === 'editor' || (split && listsFiles(panel.tool)))
  /** The editor stays mounted once opened, so switching to another tool never drops unsaved edits. */
  const [editorOpened, setEditorOpened] = useState(editorShown)
  if (editorShown && !editorOpened) setEditorOpened(true)
  /**
   * The browser's tabs, each its own page; like the editor they stay
   * mounted, so a page is still there when you come back.
   */
  const [browserTabs, setBrowserTabs] = useState<BrowserTab[]>(saved?.pages ?? [])
  const [activeBrowser, setActiveBrowser] = useState<string | null>(saved?.activePage ?? null)
  /** Pages shown since the task opened. One from last time loads when it's first shown, not all at once. */
  const [shownPages, setShownPages] = useState<ReadonlySet<string>>(new Set())
  const browserShown = panel.open && panel.tool === 'browser'
  if (browserShown && activeBrowser && !shownPages.has(activeBrowser)) setShownPages(new Set(shownPages).add(activeBrowser))
  const browserRef = useRef({ tabs: browserTabs, active: activeBrowser })
  useEffect(() => {
    browserRef.current = { tabs: browserTabs, active: activeBrowser }
  }, [browserTabs, activeBrowser])
  const newBrowserTab = useCallback(() => {
    const tab: BrowserTab = { id: crypto.randomUUID(), label: 'New Tab', icon: null, address: null }
    browserRef.current = { tabs: [...browserRef.current.tabs, tab], active: tab.id }
    setBrowserTabs((list) => [...list, tab])
    setActiveBrowser(tab.id)
    return tab.id
  }, [])
  /** And the desktop, so its connection survives switching tools. */
  const desktopShown = panel.open && panel.tool === 'desktop'
  const [desktopOpened, setDesktopOpened] = useState(desktopShown)
  if (desktopShown && !desktopOpened) setDesktopOpened(true)
  const [desktopOn, setDesktopOn] = useState(saved?.desktop ?? false)
  /** A local link clicked in the chat, for a browser tab to open. */
  const [browserRequest, setBrowserRequest] = useState<{ address: string; nonce: number; tab: string } | null>(null)
  /** The desktop app: a server in the sandbox opens in the user's own browser, through its preview link. */
  const openOutside = useCallback(
    async (address: string) => {
      const target = parseAddress(address)
      if (!target) return void toast.error('Enter a local address, like localhost:3000 or just 3000.')
      try {
        const { url } = (await api.post(`/tasks/${task.id}/preview`, { port: target.port })).data.data as { url: string }
        window.open(`${url.replace(/\/$/, '')}${target.path}`, '_blank', 'noopener,noreferrer')
      } catch (error) {
        toast.error('Couldn’t open that port', { description: apiErrorMessage(error) })
      }
    },
    [task.id],
  )
  const [terminals, setTerminals] = useState<SavedTerminals | null>(saved?.terminals ?? null)
  /** Mounts the terminal panel once opened. The shells keep running on the server, even after the page is left. */
  const terminalShown = panel.open && panel.tool === 'terminal'
  const [terminalStarted, setTerminalStarted] = useState(terminalShown)
  if (terminalShown && !terminalStarted) setTerminalStarted(true)
  if (terminalShown && !terminals) setTerminals(firstTerminals(task.id))
  // Connected before they're looked at, once the page has settled: opening one is then instant.
  const shells = useRef<string[]>([])
  useEffect(() => {
    shells.current = terminals?.tabs.map((tab) => tab.sid) ?? []
  }, [terminals])
  const hasSandbox = !!task.sandbox
  useEffect(() => {
    if (!hasSandbox) return
    const timer = setTimeout(
      () => void import('@/lib/terminalPool').then(({ warmTerminals }) => warmTerminals(task.id, shells.current)).catch(() => {}),
      1000,
    )
    return () => clearTimeout(timer)
  }, [task.id, hasSandbox])
  /** They came back with the page: they don't take the keyboard from the chat. */
  const [terminalQuiet, setTerminalQuiet] = useState(terminalStarted)
  const panelRef = useRef(panel)
  const changePanel = useCallback(
    (next: TaskPanel) => {
      panelRef.current = next
      setPanelState(next)
      if (!next.open) setFull(false)
      if (!next.open || next.tool !== 'terminal') setTerminalQuiet(false)
      if (next.open && next.tool === 'browser' && !browserRef.current.tabs.length) newBrowserTab()
    },
    [newBrowserTab],
  )
  /** Opens or shuts the panel, on a tool if one's given: its tab, or a new one. */
  const setPanel = useCallback(
    ({ open = panelRef.current.open, tool }: { open?: boolean; tool?: PanelTool }) => {
      const now = { ...panelRef.current, open }
      changePanel(tool ? withTool(now, tool) : now)
    },
    [changePanel],
  )
  /** The chat is beside the panel, unless that has the whole page; below lg the open panel covers it. */
  const uncoverChat = useCallback(() => {
    setFull(false)
    if (!matches(WIDE)) setPanel({ open: false })
  }, [setPanel])

  const closeBrowserTab = (id: string) => {
    const index = browserTabs.findIndex((tab) => tab.id === id)
    const rest = browserTabs.filter((tab) => tab.id !== id)
    setBrowserTabs(rest)
    if (activeBrowser === id) setActiveBrowser((rest[index] ?? rest[index - 1])?.id ?? null)
    if (!rest.length) changePanel(withoutTool(panelRef.current, 'browser'))
  }

  const openInBrowser = useCallback(
    (address: string) => {
      if (desktop) return void openOutside(address)
      const { tabs: list, active } = browserRef.current
      const tab = active && list.some((item) => item.id === active) ? active : newBrowserTab()
      setBrowserRequest((last) => ({ address, nonce: (last?.nonce ?? 0) + 1, tab }))
      setPanel({ open: true, tool: 'browser' })
    },
    [newBrowserTab, openOutside, setPanel],
  )

  const tabs = useEditorTabs(saved ? { tabs: saved.files, active: saved.activeFile } : undefined)
  const openTab = tabs.open
  const open = useCallback(
    (target: string, options?: OpenOptions) => {
      openTab(target, options)
      // Beside the file list where there's room, in its place where there isn't.
      const beside = splitRef.current && panelRef.current.open && listsFiles(panelRef.current.tool)
      const next = { ...withTool(panelRef.current, 'editor'), open: true }
      changePanel(beside ? { ...next, tool: panelRef.current.tool } : next)
    },
    [openTab, changePanel],
  )

  /** Closes a tool's tab. The desktop keeps running in the sandbox: open again, it's as it was. */
  const closeTool = (tool: PanelTool) => {
    if (tool === 'editor') setEditorOpened(false)
    if (tool === 'desktop') setDesktopOpened(false)
    changePanel(withoutTool(panelRef.current, tool))
  }
  /** Asks about unsaved edits. */
  const closeFile = async (target: string) => {
    const last = tabs.tabs.length === 1
    if ((await tabs.close([target])) && last) closeTool('editor')
  }
  /** Ends its shell too. */
  const closeTerminal = (id: number) => {
    const closing = terminals?.tabs.find((tab) => tab.id === id)
    if (!terminals || !closing) return
    endShell(task.id, closing.sid, !!task.sandbox)
    const rest = withoutTerminal(terminals, id)
    setTerminals(rest)
    if (rest) return
    setTerminalStarted(false)
    closeTool('terminal')
  }
  /** Picked from the + menu: a new page or terminal, or the tool's one tab. */
  const addTab = (tool: PanelTool) => {
    if (tool === 'browser') newBrowserTab()
    if (tool === 'terminal') {
      setTerminalQuiet(false)
      if (terminals && terminals.tabs.length >= MAX_TERMINALS) toast.info(`A task can have up to ${MAX_TERMINALS} terminals`)
      setTerminals(addTerminal(terminals))
    }
    setPanel({ tool })
  }

  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  const [resizing, setResizing] = useState(false)
  /** The panel's contents stay while it slides shut, then go, unless something in it has to keep running. */
  const [panelContent, setPanelContent] = useState(panel.open)
  if (panel.open && !panelContent) setPanelContent(true)
  const keepPanel = terminalStarted || editorOpened || desktopOpened || shownPages.size > 0
  const measurePanel = useCallback((el: HTMLDivElement | null) => {
    if (!el || desktop) return
    const measure = () => {
      splitRef.current = el.clientWidth >= SPLIT_PX
      setSplit(splitRef.current)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The widest the panel gets: what the chat leaves it. Set straight on the page, so resizing the window renders nothing.
  const pageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const page = pageRef.current
    if (!page) return
    const measure = () => page.style.setProperty('--panel-max', `${Math.max(TASK_SIDEBAR.min, page.clientWidth - CHAT_MIN_PX)}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(page)
    return () => observer.disconnect()
  }, [])

  // ⌘⇧F: the Search view, its box focused.
  const [searchNonce, setSearchNonce] = useState(0)
  const searchFiles = () => {
    setPanel({ open: true, tool: 'search' })
    setSearchNonce((nonce) => nonce + 1)
  }

  // ⌘P: Go to File, matching names.
  const quickOpen = async () => {
    let index: { paths: string[]; truncated: boolean }
    try {
      index = await queryClient.fetchQuery(fileIndexQuery(task.id))
    } catch (error) {
      toast.error("Couldn't list the files", { description: apiErrorMessage(error) })
      return
    }
    const picked = await quickInput({
      placeholder: 'Search files by name',
      fuzzy: true,
      items: index.paths.map((path) => {
        const slash = path.lastIndexOf('/')
        const name = path.slice(slash + 1)
        return { label: name, description: slash > 0 ? path.slice(0, slash) : undefined, value: path, icon: <EntryIcon name={name} /> }
      }),
    })
    if (picked) open(picked)
  }

  // The agent changes files while it runs: reload them when a run ends. Its account's usage limits change too.
  const [lastStatus, setLastStatus] = useState(task.status)
  if (lastStatus !== task.status) {
    setLastStatus(task.status)
    if (lastStatus === 'RUNNING') {
      void queryClient.invalidateQueries({ queryKey: taskFilesKey(task.id) })
      void queryClient.invalidateQueries({ queryKey: taskGitKey(task.id) })
      void queryClient.invalidateQueries({ queryKey: ['provider-credentials'] })
    }
  }
  const send = useSendMessage(task.id)
  const attachments = useAttachments()
  const stop = useStopRun(task.id)
  const stopRun = () =>
    chat &&
    stop.mutate(chat.id, {
      onError: (error) => toast.error("Couldn't stop the agent", { description: apiErrorMessage(error) }),
    })
  const createChat = useCreateChat(task.id)
  const closeChat = useCloseChat(task.id)
  const initialChatId = requestLink?.chatId ?? saved?.chatId
  const [chatId, setChatId] = useState(() => task.chats.find((chat) => chat.id === initialChatId)?.id ?? task.chats[0]?.id)
  const [dismissedRequestLink, dismissRequestLink] = useState(false)
  // The tab shown last: kept for the moment a picked one isn't in the task yet (a new tab, a frame
  // before it's added), instead of jumping to the first tab and back.
  const [shownId, setShownId] = useState(chatId)
  const chat = task.chats.find((c) => c.id === chatId) ?? task.chats.find((c) => c.id === shownId) ?? task.chats[0]
  if (chat && chat.id !== shownId) setShownId(chat.id)

  // What's open, remembered for the next visit: here, in a new tab or on another device.
  const layout: TaskLayout = {
    // Shut on a small screen because it would cover the page: not a choice for wide ones.
    ...savedPanel(panel, matches(WIDE), saved),
    chatId: chat?.id ?? null,
    files: tabs.tabs,
    activeFile: tabs.active,
    pages: browserTabs,
    activePage: activeBrowser,
    terminals,
    desktop: desktopOn,
  }
  const layoutKey = JSON.stringify(layout)
  const savedKey = useRef(layoutKey)
  useEffect(() => {
    if (savedKey.current === layoutKey) return
    savedKey.current = layoutKey
    saveLayout(task.id, JSON.parse(layoutKey) as TaskLayout)
  }, [task.id, layoutKey])
  useEffect(() => () => flushLayout(task.id), [task.id])

  const newChats = useNewChats(task.id)
  /** A tab the server hasn't made yet: it takes no messages and can't close. */
  const unsaved = (id: string | undefined) => isPendingChat(id) || (!!id && newChats.includes(id))
  const messages = task.messages.filter((m) => m.chatId === chat?.id)
  /**
   * Messages sent to steer a running chat, by chat: shown at the end of the conversation at once,
   * until the run shows them where the agent took them in.
   */
  const [steering, setSteering] = useState<Record<string, PendingSteer[]>>({})
  /** The steers each chat's runs show, by step id. */
  const steersInRuns = (chatId: string) =>
    new Set(
      task.messages
        .filter((message) => message.chatId === chatId)
        .flatMap((message) => (message.run?.steps ?? []).flatMap((step) => (step.kind === 'steer' ? [step.id] : []))),
    )
  /** Whether a task's runs show the steer with this id (the server's copy, fresh off a send). */
  const steerShown = (at: Task, chatId: string | undefined, steerId: string | undefined) =>
    !!chatId &&
    !!steerId &&
    at.messages
      .filter((message) => message.chatId === chatId)
      .some((message) => message.run?.steps?.some((step) => step.kind === 'steer' && step.id === `steer-${steerId}`))
  /** Each chat keeps its own unsent draft. */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const prompt = (chat && drafts[chat.id]) ?? ''
  const setPrompt = (text: string) => chat && setDrafts((all) => ({ ...all, [chat.id]: text }))
  /** Each chat's picks before they're sent: its harness (while it has no messages), model and effort. */
  const [picks, setPicks] = useState<Record<string, { harness?: string; model?: string; effort?: string }>>({})
  const { harnesses, agentOf, commandsOf, modelsListed, modelsDiscovering } = useHarnesses()
  // For "@" in the prompt: every file in the task's repo (cached for a while).
  const loadFiles = useCallback(async () => (await queryClient.fetchQuery(fileIndexQuery(task.id))).paths, [queryClient, task.id])
  const harnessOf = (c: TaskChat) => picks[c.id]?.harness ?? c.agentCredentialId ?? task.agentCredentialId
  const pick = chat ? (picks[chat.id] ?? {}) : {}
  const harness = chat ? harnessOf(chat) : task.agentCredentialId
  const ownHarness = harness === task.agentCredentialId
  const agentInfo = agentOf(harness).info
  const model = resolveModel(agentInfo, pick.model ?? chat?.model ?? (ownHarness ? task.model : null) ?? '')
  const effort = pick.effort ?? chat?.effort ?? (ownHarness ? task.effort : null) ?? ''
  const setPick = (patch: { harness?: string; model?: string; effort?: string }) =>
    chat && setPicks((all) => ({ ...all, [chat.id]: { ...all[chat.id], ...patch } }))
  /** The other accounts (keys) for the chat's agent, to switch to mid-chat: none to show with just the one. */
  const sameAgent = harnesses.filter((h) => !h.disabled && h.agent === agentOf(harness).id)
  const accounts = sameAgent.length > 1 ? sameAgent : undefined
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  /** Follow the conversation as it grows, unless the user scrolled up to read. */
  const nearBottom = useRef(true)
  // Scrolled down: the top edge fades, so the chat slides under the header.
  const [scrolled, setScrolled] = useState(false)
  // Scrolled up away from the latest: a button above the box jumps back down.
  const [farFromBottom, setFarFromBottom] = useState(false)
  const measureScroll = (el: HTMLElement) => {
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    nearBottom.current = fromBottom < 120
    setFarFromBottom(fromBottom > 300)
    setScrolled(el.scrollTop > 4)
  }
  /** Nothing said in the chat yet: its agent, whose logo stands in the middle (once it's known). */
  const emptyAgent = chat && !messages.length && !steering[chat.id]?.length && agentOf(harness).id ? agentOf(harness) : null
  const running = chat?.status === 'RUNNING'
  const [access, setAccess] = useAccessMode()
  const settings = useSettings()
  const refreshTask = useRefreshTask(task.id)
  const replyToAgent = useReplyToAgent(task.id)
  const lastReply = messages.findLast((m) => m.role === 'AGENT')
  // Live as soon as the server has the reply, while its sandbox and agent are still readied too: the
  // stream waits for the run to start, so a background tab (where polling stops) doesn't miss it.
  const liveMessageId = running && lastReply?.status === 'RUNNING' && !lastReply.id.startsWith('pending-') ? lastReply.id : undefined
  const stream = useOpenLiveRun(task.id, chat?.id, liveMessageId, refreshTask)
  const chatSteers = chat ? steering[chat.id] : undefined
  const shownSteers = chat && chatSteers?.length ? steersInRuns(chat.id) : null
  const pendingSteers = chatSteers?.filter((item) => !shownSteers?.has(`steer-${item.id}`))
  // A chat that stopped with steers its runs never showed (its agent never started, or it was stopped first):
  // they didn't reach the agent, so their text goes back in the box.
  useEffect(() => {
    for (const [chatId, items] of Object.entries(steering)) {
      if (!items.length || task.chats.find((c) => c.id === chatId)?.status === 'RUNNING') continue
      const shown = steersInRuns(chatId)
      const lost = items.filter((item) => item.sent && !shown.has(`steer-${item.id}`))
      setSteering((all) => ({ ...all, [chatId]: (all[chatId] ?? []).filter((item) => !item.sent) }))
      if (!lost.length) continue
      const text = lost.map((item) => item.text).join('\n\n')
      setDrafts((all) => ({ ...all, [chatId]: all[chatId]?.trim() ? `${all[chatId]}\n\n${text}` : text }))
      toast.info(lost.length === 1 ? 'Your message didn’t reach the agent' : 'Your messages didn’t reach the agent', {
        description: 'It’s back in the box, to send again.',
      })
    }
    // Only when a chat's status changes: what's in the runs is read then.
  }, [task.chats])

  const selectChat = (id: string) => {
    dismissRequestLink(true)
    setChatId(id)
    nearBottom.current = true
    uncoverChat()
  }
  // Optimistic: the tab opens at once, under the id it keeps, ready to pick an agent and type in.
  const onNewChat = async () => {
    const id = newChatId()
    const previous = chat?.id
    selectChat(id)
    try {
      await createChat.mutateAsync(id)
    } catch (error) {
      setChatId((current) => (current === id ? previous : current))
      toast.error("Couldn't open a new chat", { description: apiErrorMessage(error) })
    }
  }
  const onCloseChat = async (id: string) => {
    const index = task.chats.findIndex((c) => c.id === id)
    const hasMessages = task.messages.some((m) => m.chatId === id)
    if (
      hasMessages &&
      !(await confirm({ title: 'Close this chat?', description: 'Its messages are deleted.', confirmLabel: 'Close chat' }))
    )
      return
    // Closing the open tab moves to its neighbor; the tab goes at once and comes back if the server refuses.
    const previous = chat?.id
    if (id === previous) setChatId((task.chats[index + 1] ?? task.chats[index - 1])?.id)
    try {
      await closeChat.mutateAsync(id)
    } catch (error) {
      setChatId(previous)
      toast.error("Couldn't close the chat", { description: apiErrorMessage(error) })
    }
  }

  // Keyboard shortcuts for this task (their keys: lib/shortcuts/commands).
  const stepChat = (by: 1 | -1) => {
    const at = task.chats.findIndex((c) => c.id === chat?.id)
    const next = task.chats[(at + by + task.chats.length) % task.chats.length]
    if (next && task.chats.length > 1) selectChat(next.id)
  }
  const showPanel = (tool: PanelTool) => setPanel({ open: !(panel.open && panel.tool === tool), tool })
  useCommands({
    ...(!desktop && {
      'file.quickOpen': () => void quickOpen(),
      'panel.search': searchFiles,
      'editor.commandPalette': () => {
        const editor = getActiveEditor()
        if (!editor) return false
        editor.focus()
        editor.trigger('keyboard', 'editor.action.quickCommand', null)
      },
      'view.editor': () => showPanel('editor'),
      'view.browser': () => showPanel('browser'),
      'panel.files': () => showPanel('files'),
    }),
    'view.chat': () => setPanel({ open: false }),
    'view.desktop': () => showPanel('desktop'),
    'panel.toggle': () => setPanel({ open: !panel.open }),
    'panel.changes': () => showPanel('changes'),
    'terminal.toggle': () => showPanel('terminal'),
    'chat.stop': () => {
      if (!running) return false
      stopRun()
    },
    'chat.new': () => void onNewChat(),
    'chat.previous': () => stepChat(-1),
    'chat.next': () => stepChat(1),
  })

  // Follow the conversation as it grows (however it grows), unless the user scrolled up to read.
  useEffect(() => {
    const list = listRef.current
    const el = scrollRef.current
    if (!list || !el) return
    const observer = new ResizeObserver(() => {
      if (nearBottom.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [])
  // Another chat opens at its latest. Measured here too: one too short to scroll fires no scroll
  // event, and would keep the last chat's jump-down button and faded top.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    measureScroll(el)
  }, [chat?.id])

  // A thread search result opens on the message it was found by: its chat, scrolled to it, its words marked.
  const navigate = useNavigate()
  useEffect(() => {
    if (!find || !task.chats.some((c) => c.id === find.chatId)) return
    setChatId(find.chatId)
    uncoverChat()
  }, [find, task.chats, uncoverChat])
  useEffect(() => {
    if (!find || chat?.id !== find.chatId) return
    const index = messages.findIndex((m) => m.id === find.messageId)
    const el = index === -1 ? undefined : listRef.current?.children[index]
    if (!el) return
    // After the chat's own jump to its latest.
    const frame = requestAnimationFrame(() => {
      nearBottom.current = false
      el.scrollIntoView({ block: 'center' })
      highlightWords(el, find.words)
      // Done with it: a reload or going back here doesn't jump again.
      void navigate(location.pathname + location.search, { replace: true, state: null })
    })
    return () => cancelAnimationFrame(frame)
  }, [find, chat?.id, messages, navigate, location.pathname, location.search])
  // The marks go with the chat they're in.
  useEffect(() => () => clearWordHighlights(), [chat?.id])

  /** `now`: the agent drops what it's doing for it, instead of getting to it at its next step. */
  const submit = async (now = false) => {
    const text = prompt.trim()
    const target = chat?.id
    const files = await attachments.take()
    setPrompt('')
    // While the agent works, the message steers it: shown at once, until its run shows it.
    const steerId = running && target ? crypto.randomUUID() : undefined
    const settle = (keep: boolean) =>
      target &&
      steerId &&
      setSteering((all) => ({
        ...all,
        [target]: (all[target] ?? []).flatMap((item) => (item.id !== steerId ? [item] : keep ? [{ ...item, sent: true }] : [])),
      }))
    if (target && steerId) setSteering((all) => ({ ...all, [target]: [...(all[target] ?? []), { id: steerId, text, files: files.info }] }))
    try {
      const sent = await sendPrompt(text, {
        attachments: files.payload.length ? files.payload : undefined,
        attachmentInfo: files.info,
        steerId,
        now: (now && !!steerId) || undefined,
      })
      // It started a run of its own instead (the agent had just finished): the conversation has it.
      // Unless that run is over too and never showed the steer: it didn't reach the agent, so it goes back.
      const shown = steerShown(sent.task, target, steerId)
      const stillRunning = sent.task.chats.some((chat) => chat.id === target && chat.status === 'RUNNING')
      if (sent.steered && !shown && !stillRunning) {
        settle(false)
        if (target) setDrafts((all) => ({ ...all, [target]: all[target]?.trim() ? `${all[target]}\n\n${text}` : text }))
        toast.info('Your message didn’t reach the agent', { description: 'It’s back in the box, to send again.' })
      } else {
        settle(sent.steered)
      }
    } catch (error) {
      settle(false)
      if (target) setDrafts((all) => ({ ...all, [target]: text }))
      files.restore()
      toast.error("Couldn't send", { description: apiErrorMessage(error) })
    }
  }

  // An effort the model doesn't take (picked for another model) becomes the model's own default.
  const { efforts, defaultEffort } = effortChoices(agentInfo, model)
  const sentEffort = !effort || efforts.includes(effort) ? effort : defaultEffort
  // While a follow-up is typed, its sandbox is woken and its agent started. At work, both are up.
  const canPrepare = settings.data?.prepareAhead && chat && !running && !unsaved(chat.id) && !task.archived && !send.isPending
  usePrepareMessage(
    task.id,
    chat?.id ?? '',
    prompt,
    canPrepare ? { chatId: chat.id, model, effort: sentEffort, access, agentCredentialId: pick.harness } : null,
  )

  const sendPrompt = async (
    text: string,
    files: {
      attachments?: AttachmentPayload[]
      reuseAttachments?: string[]
      attachmentInfo?: AttachmentInfo[]
      steerId?: string
      now?: boolean
    },
  ) => {
    nearBottom.current = true
    return send.mutateAsync({
      prompt: text,
      model,
      effort: sentEffort,
      chatId: chat?.id,
      access,
      agentCredentialId: pick.harness,
      ...files,
    })
  }

  // Pictures the agent made in the sandbox show in its replies; a click opens them in the editor.
  const workRoot = task.workPath ?? task.sandbox?.workPath
  const taskFiles = useMemo(() => ({ taskId: task.id, root: workRoot, open }), [task.id, workRoot, open])

  return (
    <OpenInBrowserContext.Provider value={openInBrowser}>
      <TaskFilesContext.Provider value={taskFiles}>
        <div ref={pageRef} className="flex h-full overflow-hidden">
          {/* A full screen panel slides over it, and never moves or resizes it (see the panel's margin). */}
          <div className="flex min-w-0 flex-1 flex-col" inert={full}>
            <TaskHeader
              task={task}
              chatId={chat?.id}
              onSelectChat={selectChat}
              onNewChat={onNewChat}
              onCloseChat={onCloseChat}
              chatAgent={(c) => agentOf(harnessOf(c))}
              creatingChat={createChat.isPending}
              unsavedChat={unsaved}
              indent={sidebarCollapsed}
              panelOpen={panel.open}
              onOpenPanel={() => setPanel({ open: true })}
            />
            {task.slackOrigin && (
              <a
                className="self-start px-3 pb-1 text-xs text-fg-muted hover:text-foreground hover:underline"
                href={task.slackOrigin.url}
                target="_blank"
                rel="noreferrer"
              >
                {task.slackOrigin.connected ? 'Open in Slack' : 'Open Slack origin (disconnected)'}
              </a>
            )}
            <div className="flex min-h-0 flex-1">
              <div data-shortcut-area="chat" className="@container relative flex min-w-0 flex-1 flex-col">
                <div
                  aria-hidden
                  className={cx(
                    'pointer-events-none absolute top-0 right-3 left-0 z-10 h-10 bg-linear-to-b from-background to-transparent transition-opacity duration-200',
                    scrolled ? 'opacity-100' : 'opacity-0',
                  )}
                />
                <div
                  ref={scrollRef}
                  onScroll={(event) => measureScroll(event.currentTarget)}
                  className={cx('min-h-0 flex-1 overflow-y-auto', emptyAgent && 'relative')}
                >
                  {emptyAgent && (
                    <div className="pointer-events-none absolute inset-0 grid place-items-center">
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.div
                          key={emptyAgent.id}
                          initial={{ opacity: 0, scale: 0.9 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.1 } }}
                          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                        >
                          <AgentLogo agent={emptyAgent.id} name={emptyAgent.name} className="size-20" />
                        </motion.div>
                      </AnimatePresence>
                    </div>
                  )}
                  <ol ref={listRef} className="chat-log mx-auto flex w-full max-w-3xl flex-col gap-10 px-4 pt-4 pb-10 sm:pt-8">
                    {messages.map((message) =>
                      message.role === 'USER' ? (
                        <UserMessage key={message.id} taskId={task.id} message={message} />
                      ) : (
                        <AgentMessage
                          key={message.id}
                          taskId={task.id}
                          message={message}
                          stream={message.id === liveMessageId ? stream : null}
                        />
                      ),
                    )}
                    {pendingSteers && pendingSteers.length > 0 && (
                      <li className="-mt-6 flex animate-fade-up flex-col gap-3 empty:hidden">
                        {pendingSteers.map((item) => (
                          <PendingSteerBubble key={item.id} taskId={task.id} item={item} stream={stream} />
                        ))}
                      </li>
                    )}
                  </ol>
                </div>

                <div className="relative mx-auto w-full max-w-3xl px-2 pb-2 sm:px-4 sm:pb-4">
                  <AnimatePresence>
                    {farFromBottom && (
                      <motion.button
                        type="button"
                        aria-label="Scroll to the latest"
                        title="Scroll to the latest"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 6, transition: { duration: 0.12 } }}
                        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                        onClick={() => {
                          nearBottom.current = true
                          scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
                        }}
                        className="absolute -top-11 left-1/2 z-10 -ml-4 grid size-8 place-items-center rounded-full border border-border bg-surface text-fg-muted shadow-card transition-colors hover:text-foreground"
                      >
                        <LuArrowDown className="size-4" />
                      </motion.button>
                    )}
                  </AnimatePresence>
                  {task.archived ? (
                    <Notice icon={<IconArchive />} className="justify-center">
                      This task is archived. Unarchive it from the menu to continue.
                    </Notice>
                  ) : (
                    <>
                      {task.hasSnapshot && !running && (
                        <p className="mb-2 px-4 text-center text-[12.5px] leading-[18px] text-balance text-fg-subtle">
                          This task's sandbox was cleaned up after going unused. Your work is saved, and your next message restores it.
                        </p>
                      )}
                      {((requestLink && !dismissedRequestLink) || (chat && lastReply?.status === 'RUNNING')) && (
                        <LiveRequestCard
                          stream={stream}
                          fallbackRun={lastReply?.status === 'RUNNING' ? lastReply.run : null}
                          liveMessageId={liveMessageId}
                          chatId={chat?.id}
                          focusLink={dismissedRequestLink ? null : requestLink}
                          onDismiss={() => dismissRequestLink(true)}
                          onReply={(runId, requestId, reply) => {
                            if (!chat) return Promise.resolve()
                            return replyToAgent.mutateAsync({ chatId: chat.id, runId, requestId, reply }).catch((error: unknown) => {
                              toast.error("Couldn't answer the agent", { description: apiErrorMessage(error) })
                              throw error
                            })
                          }}
                        />
                      )}
                      <Composer
                        key={chat?.id}
                        value={prompt}
                        onChange={setPrompt}
                        onSubmit={() => void submit()}
                        onSendNow={running ? () => void submit(true) : undefined}
                        pending={send.isPending}
                        onStop={running ? stopRun : undefined}
                        stopping={stop.isPending}
                        // A tab still being made can't take messages yet. While the agent works, what's sent steers it.
                        disabled={isPendingChat(chat?.id)}
                        placeholder={running ? 'The agent is working. Send a message to steer it…' : 'Ask for a follow-up…'}
                        phonePlaceholder={running ? 'Send a message to steer it…' : undefined}
                        commands={commandsOf(harness)}
                        modelPicker={{
                          agent: agentInfo,
                          model,
                          effort,
                          onSelect: setPick,
                          modelsListed: modelsListed(harness),
                          modelsDiscovering: modelsDiscovering(harness),
                        }}
                        // /agent only where the chip's harness list can change (see below), and has more than one to pick.
                        pickers={[
                          ...(chat &&
                          !isPendingChat(chat.id) &&
                          !running &&
                          ((messages.length === 0 ? harnesses : accounts) ?? []).filter((h) => !h.disabled).length > 1
                            ? [
                                agentPicker((messages.length === 0 ? harnesses : accounts) ?? [], harness, (id) =>
                                  setPick({ harness: id, model: '', effort: '' }),
                                ),
                              ]
                            : []),
                          accessPicker(access, setAccess),
                        ]}
                        loadFiles={loadFiles}
                        attachments={attachments}
                        footer={
                          <>
                            {/* A chat picks its harness before its first message; then only its account, for the same agent.
                            While its tab is still being made or the agent works, it shows but can't change. */}
                            <AgentMenu
                              agent={agentInfo}
                              harnesses={chat ? (messages.length === 0 ? harnesses : accounts) : undefined}
                              harnessLocked={isPendingChat(chat?.id) || running}
                              harness={harness}
                              onHarnessChange={(id) => setPick({ harness: id, model: '', effort: '' })}
                              model={model}
                              onModelChange={(value) => setPick({ model: value })}
                              effort={effort}
                              onEffortChange={(value) => setPick({ effort: value })}
                              modelsListed={modelsListed(harness)}
                              modelsDiscovering={modelsDiscovering(harness)}
                            />
                          </>
                        }
                        // In the box's dark tray, under it on the left: the branch the sandbox is on, to switch.
                        tray={
                          <>
                            {task.sandbox?.workPath && <BranchPicker task={task} locked={running} />}
                            {/* At the tray's right: what the agent may do, then each agent account's limits. */}
                            <span className="ml-auto flex shrink-0 items-center gap-1">
                              <AccessChip value={access} onChange={setAccess} />
                              <UsageButton iconOnly above className="relative mr-1.5 flex h-7 items-center" />
                            </span>
                          </>
                        }
                      />
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
          {/* Below lg it's a sheet over the page: a tap beside it shuts it. */}
          <AnimatePresence>
            {panel.open && (
              <motion.div
                aria-hidden
                className="fixed inset-0 z-40 bg-[var(--scrim)] lg:hidden"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setPanel({ open: false })}
              />
            )}
          </AnimatePresence>
          {/* Full-height column on wide screens (it widens open). Below that, a sheet sliding in from the
          right: the whole screen on a phone, its own width from sm (a tablet), the page beside it.
          Kept mounted while shut, so running shells survive. */}
          <aside
            className={cx(
              'fixed inset-y-0 right-0 z-40 w-full border-border bg-background duration-300 ease-soft motion-reduce:transition-none sm:max-w-full sm:shadow-popover lg:relative lg:inset-auto lg:z-25 lg:shrink-0 lg:translate-x-0 lg:shadow-none',
              // (On wide screens it's over the chat's raised bits, z-20 at most, and under the shell's Show sidebar button, z-30.)
              // Full screen, what it gains in width it takes back in margin, in step: to the chat it's as wide as before, all the way.
              full
                ? 'sm:w-full lg:ml-[calc(min(var(--sidebar-width),var(--panel-max,50vw))-100%)] lg:[--panel-width:100%]'
                : 'sm:w-(--sidebar-width) lg:[--panel-width:min(var(--sidebar-width),var(--panel-max,50vw))]',
              // Only opening and closing slide. `transition-none`, not just no transition class: the duration alone animates everything.
              resizing ? 'transition-none' : 'transition-[translate,width,margin,visibility]',
              panel.open ? cx('lg:w-(--panel-width)', !full && 'border-l') : 'invisible translate-x-full lg:w-0',
            )}
            style={{ '--sidebar-width': `${sidebarWidth}px` } as React.CSSProperties}
            data-sidebar-width
            inert={!panel.open}
            onTransitionEnd={(event) => {
              if (event.target === event.currentTarget && !panel.open) setPanelContent(false)
            }}
          >
            {(panelContent || keepPanel) && (
              // Its own width, so sliding clips it instead of squeezing it (at the right, where it stays as full screen ends).
              // Never under TASK_SIDEBAR.min, whatever its width comes to: without one it would be a sliver.
              <div ref={measurePanel} className="relative ml-auto h-full lg:w-(--panel-width) lg:min-w-[360px]">
                {!full && <SidebarResizer width={sidebarWidth} onResize={setSidebarWidth} onDragChange={setResizing} />}
                <TaskSidebar
                  task={task}
                  visible={panel.open}
                  tool={panel.tool}
                  bar={{
                    tabs: panel.tabs,
                    tool: panel.tool,
                    pages: browserTabs,
                    activePage: activeBrowser,
                    full,
                    onFullChange: setFull,
                    indent: full && sidebarCollapsed,
                    files: tabs,
                    terminals,
                    onSelect: (tool) => setPanel({ tool }),
                    onSelectPage: (id) => {
                      setActiveBrowser(id)
                      setPanel({ tool: 'browser' })
                    },
                    onSelectFile: (target) => {
                      tabs.setActive(target)
                      setPanel({ tool: 'editor' })
                    },
                    onSelectTerminal: (id) => {
                      setTerminals((now) => now && { ...now, activeId: id })
                      setTerminalQuiet(false)
                      setPanel({ tool: 'terminal' })
                    },
                    onCloseTool: closeTool,
                    onClosePage: closeBrowserTab,
                    onCloseFile: (target) => void closeFile(target),
                    onCloseTerminal: closeTerminal,
                    onAdd: addTab,
                  }}
                  split={split}
                  selectedFile={tabs.active}
                  searchNonce={searchNonce}
                  onFilesRemoved={(paths, renamedTo) => {
                    // Tabs on what's gone close; a renamed open file reopens under its new name.
                    const gone = (target: string) => {
                      const { path } = parseTarget(target)
                      return paths.some((removed) => path === removed || path.startsWith(`${removed}/`))
                    }
                    const closing = tabs.tabs.map((tab) => tab.target).filter(gone)
                    const wasOpen = closing.some((target) => target === paths[0])
                    if (closing.length)
                      void tabs.close(closing).then((closed) => {
                        if (closed && renamedTo && wasOpen) open(renamedTo, { pin: true })
                      })
                  }}
                  onOpenFile={open}
                  terminalStarted={terminalStarted}
                  terminals={terminals}
                  onAdoptShells={(sids) => setTerminals((now) => now && adoptShells(now, sids))}
                  terminalQuiet={terminalQuiet}
                  onClose={() => setPanel({ open: false })}
                >
                  {editorOpened && (
                    <div data-shortcut-area="editor" className={panel.tool === 'editor' || listsFiles(panel.tool) ? 'h-full' : 'hidden'}>
                      <EditorArea
                        task={task}
                        tabs={tabs}
                        onOpenFile={open}
                        onQuickOpen={quickOpen}
                        onSearch={searchFiles}
                        onOpen={listsFiles(panel.tool) ? undefined : (tool) => setPanel({ tool })}
                      />
                    </div>
                  )}
                  <div className={panel.tool === 'browser' ? 'flex h-full flex-col' : 'hidden'}>
                    {browserTabs
                      .filter((tab) => shownPages.has(tab.id))
                      .map((tab) => (
                        <div key={tab.id} className={tab.id === activeBrowser ? 'min-h-0 flex-1' : 'hidden'}>
                          <BrowserView
                            task={task}
                            initialAddress={tab.address}
                            open={browserRequest?.tab === tab.id ? browserRequest : null}
                            onTabInfo={(info) =>
                              setBrowserTabs((list) =>
                                list.map((item) =>
                                  item.id === tab.id &&
                                  (item.label !== info.label || item.icon !== info.icon || item.address !== info.address)
                                    ? { ...item, ...info }
                                    : item,
                                ),
                              )
                            }
                          />
                        </div>
                      ))}
                  </div>
                  {desktopOpened && (
                    <div className={panel.tool === 'desktop' ? 'h-full' : 'hidden'}>
                      <Suspense fallback={<Loading className="h-full" />}>
                        <DesktopView task={task} visible={desktopShown} wasOn={desktopOn} onPower={setDesktopOn} />
                      </Suspense>
                    </div>
                  )}
                </TaskSidebar>
              </div>
            )}
          </aside>
        </div>
      </TaskFilesContext.Provider>
    </OpenInBrowserContext.Provider>
  )
}

function TaskHeader({
  task,
  chatId,
  onSelectChat,
  onNewChat,
  onCloseChat,
  chatAgent,
  creatingChat,
  unsavedChat,
  indent,
  panelOpen,
  onOpenPanel,
}: {
  task: Task
  chatId: string | undefined
  onSelectChat: (chatId: string) => void
  onNewChat: () => void
  onCloseChat: (chatId: string) => void
  chatAgent: (chat: TaskChat) => { id: string | undefined; name: string }
  creatingChat: boolean
  unsavedChat: (chatId: string) => boolean
  indent: boolean
  panelOpen: boolean
  onOpenPanel: () => void
}) {
  /** Under the title: its repo, if it has one. */
  const from = task.repoFullName || EMPTY_PROJECT
  const pullRequests = (task.sandbox?.repos ?? []).flatMap((repo) =>
    repo.pullRequestUrl ? [{ repo: repo.fullName, url: repo.pullRequestUrl }] : [],
  )
  const panelHint = useShortcutHint('panel.toggle')

  // Two rows where one would crowd the title and tabs out: a phone, a tablet beside the
  // sidebar, a chat beside the open panel. Measured before paint, so it never flashes.
  const headerRef = useRef<HTMLElement>(null)
  const [compact, setCompact] = useState(() => matches(PHONE))
  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return
    const measure = () => setCompact(header.clientWidth < COMPACT_HEADER_PX)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  const chatTabs = (
    <ChatTabs
      chats={task.chats}
      activeId={chatId}
      agentOf={chatAgent}
      onSelect={onSelectChat}
      onNew={onNewChat}
      onClose={onCloseChat}
      creating={creatingChat}
      unsaved={unsavedChat}
      disabled={task.archived}
    />
  )

  const pullRequestLinks = (
    <>
      {pullRequests.length === 1 && (
        <a
          href={pullRequests[0]!.url}
          target="_blank"
          rel="noreferrer"
          aria-label="View PR"
          className={buttonClass({ variant: 'ghost', size: 'sm', className: 'shrink-0 text-success! hover:bg-success-soft!' })}
        >
          <IconPullRequest />
          <span className="hidden sm:inline">View PR</span>
          <IconArrowUpRight className="size-3.5!" />
        </a>
      )}
      {pullRequests.length > 1 && (
        // One per repo the agent changed.
        <Menu
          width="w-72"
          className="shrink-0"
          trigger={(props) => (
            <button
              type="button"
              {...props}
              aria-label="View PRs"
              className={buttonClass({ variant: 'ghost', size: 'sm', className: 'text-success! hover:bg-success-soft!' })}
            >
              <IconPullRequest />
              <span className="hidden sm:inline">View PRs</span>
              <span className="tabular-nums">{pullRequests.length}</span>
            </button>
          )}
        >
          {pullRequests.map((pr) => (
            <MenuItem
              key={pr.url}
              icon={<IconPullRequest />}
              hint={<IconArrowUpRight className="size-3.5" />}
              onSelect={() => window.open(pr.url, '_blank', 'noreferrer')}
            >
              <span className="truncate">{pr.repo}</span>
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  )

  // Only while the panel's shut: open, its own button at the window's edge closes it.
  const panelButton = (
    <IconButton
      label={desktop ? 'Diff, desktop and terminals' : 'Files, editor, browser, desktop and terminals'}
      size={compact ? 'md' : 'sm'}
      onClick={onOpenPanel}
      shortcut={panelHint}
      className={cx('shrink-0', panelOpen && 'lg:hidden')}
    >
      <IconPanelRightOpen />
    </IconButton>
  )

  // Compact: two rows. The menu button (phones), the title (and its repo) and the panel button;
  // then the chats' tabs, which scroll sideways.
  return (
    <header
      ref={headerRef}
      data-titlebar
      className={cx(
        'shrink-0',
        compact ? 'px-2 max-md:window-buttons:pl-[var(--window-buttons)]' : 'flex h-12 items-center gap-3 pr-2 pl-4',
        indent && 'md:pl-12 md:window-buttons:pl-[calc(var(--window-buttons)+32px)]',
      )}
    >
      {compact ? (
        <>
          <div className="flex h-12 items-center gap-1">
            <MenuButton />
            <div className="min-w-0 flex-1 px-1" title={`${task.title}\n${from}`}>
              <h1 className="truncate text-sm leading-5 font-medium tracking-[-0.01em]">{task.title}</h1>
              <p className="truncate text-[12px] leading-4 text-fg-subtle">{from}</p>
            </div>
            {pullRequestLinks}
            {panelButton}
          </div>
          <div className="flex h-10 items-center pb-1">{chatTabs}</div>
        </>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <h1 className="max-w-[40%] min-w-0 shrink-0 truncate text-sm font-medium tracking-[-0.01em]" title={`${task.title}\n${from}`}>
              {task.title}
            </h1>
            {chatTabs}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2">
            {pullRequestLinks}
            {panelButton}
          </div>
        </>
      )}
    </header>
  )
}

/** A message sent to steer a running chat, until its run shows it. `sent` once the server has it. */
interface PendingSteer {
  id: string
  text: string
  files: AttachmentInfo[]
  sent?: boolean
}

/** A pasted log or stack trace this long folds, so it doesn't take over the chat. */
const LONG_MESSAGE_LINES = 12
const LONG_MESSAGE_CHARS = 1200

/** "2:14 PM" today, "Dec 16, 2:14 PM" before. */
const sentAt = (iso: string) => {
  const at = new Date(iso)
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return at.toDateString() === new Date().toDateString()
    ? time
    : `${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

const UserMessage = memo(function UserMessage({ taskId, message }: { taskId: string; message: TaskMessage }) {
  const long = message.content.split('\n').length > LONG_MESSAGE_LINES || message.content.length > LONG_MESSAGE_CHARS
  const [open, setOpen] = useState(false)
  const folded = long && !open

  return (
    <li className="flex justify-end">
      {/* The hover area is the message itself (and its row below), not the whole width. */}
      <div className="group flex max-w-[85%] min-w-0 flex-col items-end gap-1">
        <SentAttachments taskId={taskId} files={message.attachments} />
        <p
          className={cx(
            // Long words and paths wrap inside the bubble instead of running out of it.
            'relative max-w-full overflow-hidden rounded-[14px] rounded-br-md bg-brand/10 px-4 py-2.5 text-[14.5px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--brand)_30%,transparent)]',
            folded && 'max-h-[18rem] [mask-image:linear-gradient(to_bottom,#000_70%,transparent)]',
          )}
        >
          {message.content}
        </p>
        {long && (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="rounded-md px-1.5 py-0.5 text-[12.5px] text-fg-muted transition-colors hover:bg-wash hover:text-foreground"
          >
            {open ? 'Show less' : 'Show more'}
          </button>
        )}
        {message.slackContext && <SlackQuotes context={message.slackContext} />}
        {/* On hover (always, on touch): when it was sent, and copy it. */}
        <div className="flex h-[30px] items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 touch:opacity-100">
          <time
            dateTime={message.createdAt}
            title={new Date(message.createdAt).toLocaleString()}
            className="mr-1 text-[12px] text-fg-faint tabular-nums"
          >
            {sentAt(message.createdAt)}
          </time>
          <CopyButton text={message.content} label="Copy message" />
        </div>
      </div>
    </li>
  )
})

/** A saved run whose message ended without it hearing (core lost it): settled the way the message was. */
const settled = (run: RunState, message: TaskMessage): RunState =>
  message.status === 'RUNNING' || run.status !== 'running'
    ? run
    : { ...run, status: message.status === 'FAILED' ? 'failed' : 'done', endedAt: run.startedAt + (message.durationMs ?? 0), waiting: [] }

const EMPTY_WAITING: UserRequest[] = []

/** The saved history is checked once by the page. Only a new acknowledgement changes this bubble. */
function PendingSteerBubble({ taskId, item, stream }: { taskId: string; item: PendingSteer; stream: LiveStream }) {
  const shown = useLivePart(stream, (run) => run?.steps.some((step) => step.kind === 'steer' && step.id === `steer-${item.id}`))
  if (shown) return null
  return (
    <SteerBubble taskId={taskId} text={item.text} files={item.files} note={item.sent ? 'Goes to the agent once it starts' : 'Sending…'} />
  )
}

function LiveRequestCard({
  stream,
  fallbackRun,
  liveMessageId,
  chatId,
  focusLink,
  onDismiss,
  onReply,
}: {
  stream: LiveStream
  fallbackRun: RunState | null
  liveMessageId: string | undefined
  chatId: string | undefined
  focusLink: TaskRequestLink | null
  onDismiss: () => void
  onReply: (runId: string, requestId: string, reply: RequestReply) => Promise<unknown>
}) {
  const live = useLivePart(stream, (run) => run)
  const run = live ?? fallbackRun
  const waiting = run?.status === 'running' ? run.waiting : EMPTY_WAITING
  const request = focusLink ? linkedTaskRequest(focusLink, chatId, run) : waiting[0]
  if (focusLink && !request) {
    const loading = !live && !fallbackRun && chatId === focusLink.chatId && liveMessageId === focusLink.runId
    return (
      <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2 text-sm">
        <span role="status">{loading ? 'Looking for the linked request…' : 'The linked request is no longer pending.'}</span>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Back to chat
        </Button>
      </div>
    )
  }
  if (!run || !request) return null
  return (
    <RequestCard
      key={`${run.id}:${request.id}`}
      request={request}
      focusRequest={Boolean(focusLink)}
      more={waiting.length - 1}
      onReply={(reply) => onReply(run.id, request.id, reply)}
    />
  )
}

const AgentMessage = memo(function AgentMessage({ taskId, message, stream }: { taskId: string; message: TaskMessage; stream: LiveStream }) {
  const [showOutput, setShowOutput] = useState(false)
  const [showSteps, setShowSteps] = useState(false)

  const run = useLivePart(stream, (live) => live) ?? message.run
  if (run) {
    return (
      <li aria-live={run.status === 'running' ? 'polite' : undefined}>
        <RunView taskId={taskId} run={settled(run, message)} error={message.error} since={new Date(message.createdAt).getTime()} />
      </li>
    )
  }
  if (message.status === 'RUNNING') return <RunningMessage message={message} />
  const failed = message.status === 'FAILED'
  const steps = message.steps ?? []

  return (
    <li className="group">
      <div className="mb-3 flex items-center gap-2 text-[12.5px] text-fg-subtle">
        {steps.length > 0 ? (
          <button
            type="button"
            onClick={() => setShowSteps((value) => !value)}
            aria-expanded={showSteps}
            className="-ml-1.5 flex h-6 items-center gap-1 rounded-md pr-2 pl-1 font-medium transition-colors hover:bg-wash hover:text-foreground"
          >
            <IconChevronRight className={cx('size-3.5 transition-transform duration-200 ease-soft', showSteps && 'rotate-90')} />
            <span className={failed ? 'text-danger' : undefined}>{failed ? 'Failed' : 'Worked'}</span>
            {message.durationMs !== null && <span className="tabular-nums">for {duration(message.durationMs)}</span>}
            <span className="text-fg-faint">·</span>
            <span className="tabular-nums">
              {steps.length} {steps.length === 1 ? 'step' : 'steps'}
            </span>
          </button>
        ) : (
          <span className="font-medium">
            <span className={failed ? 'text-danger' : undefined}>{failed ? 'Failed' : 'Worked'}</span>
            {message.durationMs !== null && <span className="tabular-nums"> for {duration(message.durationMs)}</span>}
          </span>
        )}
        <span className="h-px flex-1 bg-border" />
      </div>

      {showSteps && steps.length > 0 && (
        <div className="mb-4 animate-fade-up">
          <AgentSteps steps={steps} />
        </div>
      )}
      {message.content && <Markdown>{message.content}</Markdown>}
      {message.error && (
        <Notice tone="danger" icon={<IconError />} className="mt-3">
          {message.error}
        </Notice>
      )}

      <div className="mt-2 -ml-1.5 flex h-[30px] items-center gap-0.5 opacity-60 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
        {message.content && <CopyButton text={message.content} label="Copy reply" />}
        {message.output && (
          <Button
            variant="ghost"
            size="xs"
            icon={<IconTerminal />}
            onClick={() => setShowOutput((value) => !value)}
            aria-expanded={showOutput}
            title="Raw agent output"
          >
            {showOutput ? 'Hide output' : 'Output'}
          </Button>
        )}
      </div>
      {showOutput && message.output && (
        <div className="mt-2 animate-fade-up rounded-2xl bg-tray p-1">
          <div className="flex h-8 items-center justify-between pr-0.5 pl-3 text-[12.5px] font-medium text-fg-muted">
            Raw output
            <CopyButton text={message.output} label="Copy output" />
          </div>
          <pre className="max-h-96 overflow-auto rounded-xl bg-surface p-3 font-mono text-[12px] leading-relaxed shadow-card">
            {message.output}
          </pre>
        </div>
      )}
    </li>
  )
})

function RunningMessage({ message }: { message: TaskMessage }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  return (
    <li aria-live="polite">
      <div className="mb-3 flex items-center gap-2 text-[12.5px] text-fg-subtle">
        <span className="tabular-nums">{duration(now - new Date(message.createdAt).getTime())}</span>
        {message.phase && (
          <span className="shimmer font-medium" data-active data-text={message.phase}>
            {message.phase}
          </span>
        )}
        <span className="h-px flex-1 bg-border" />
      </div>
      {message.steps && message.steps.length > 0 ? (
        <AgentSteps steps={message.steps} live />
      ) : (
        // The same lines as the run's own loader once the agent starts, so it reads as one.
        <Skeleton widths={[75, 50]} className="gap-3 pt-1.5" />
      )}
    </li>
  )
}
