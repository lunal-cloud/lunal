import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'
import type { AccessMode, StepBody } from '@lunal/shared'
import { z } from 'zod'
import { act, openPage, screenshot, screenSize, startDesktop, type Size } from '../desktop.ts'
import { previewLink } from '../preview-links.ts'
import { listShells, readShell, typeInShell } from '../terminal.ts'

/*
 * Lunal's own tools for every agent, on top of its shell: the terminals the
 * user has open in this task (read them, type in them), and the desktop the
 * user watches in the Desktop view, and links to its servers. They run here, in the daemon. Agents get
 * them as one MCP server named "lunal": Claude Code in process, the others
 * through a small bridge they start (tool-bridge.ts). Pi and Cursor's SDK take
 * them as plain functions.
 */

type Json = Record<string, unknown>
type Result = { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean }

export const SERVER = 'lunal'

const text = (value: string): Result => ({ content: [{ type: 'text', text: value }] })
const failed = (value: string): Result => ({ ...text(value), isError: true })

interface Definition {
  name: string
  description: string
  shape: z.ZodRawShape
  /** It only looks: it never asks, and plan access may use it. */
  looks?: boolean
  run(args: never): Promise<Result>
}

/** One tool, its handler typed by its input. */
const tool = <Shape extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: Shape,
  run: (args: z.output<z.ZodObject<Shape>>) => Promise<Result>,
  options: { looks?: boolean } = {},
): Definition => ({ name, description, shape, run, ...options })

const LOOKS = { looks: true }

// ---- Terminals ----

/** Terminal ids are shown short: enough to tell a task's few apart. */
const SHORT = 8
const READ_LINES = 100
const ANSWER_LINES = 40

const KEYS = {
  enter: '\r',
  tab: '\t',
  escape: '\x1b',
  backspace: '\x7f',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  'ctrl+c': '\x03',
  'ctrl+d': '\x04',
  'ctrl+l': '\x0c',
  'ctrl+r': '\x12',
  'ctrl+z': '\x1a',
} as const
type Key = keyof typeof KEYS

/** The terminal meant: by its id (or the start of it), or the only one there is. */
const findShell = async (id: string | undefined) => {
  const shells = await listShells()
  if (!shells.length) throw new Error('The user has no terminal open in this task. Run commands with your own shell.')
  if (!id) {
    if (shells.length === 1) return shells[0]!
    throw new Error(`There are ${shells.length} terminals open: say which. ${shells.map((shell) => shell.id.slice(0, SHORT)).join(', ')}`)
  }
  const found = shells.filter((shell) => shell.id.startsWith(id))
  if (found.length !== 1) throw new Error(`No terminal "${id}". List them again: the user may have closed it.`)
  return found[0]!
}

const describeShell = (shell: Awaited<ReturnType<typeof listShells>>[number]) =>
  `${shell.id.slice(0, SHORT)}  ${shell.cwd ?? '?'}  ${shell.command ? `running: ${shell.command}` : 'at the prompt'}${shell.kind === 'start' ? '  (the environment’s start script)' : ''}`

/** What a terminal shows after typing in it. */
const answer = async (id: string) => text((await readShell(id, ANSWER_LINES)) || '(nothing on screen)')

/** Typed text without control characters, which have their own tool: what the user is asked to allow is all there is. */
const typeable = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')

const terminalId = z.string().optional().describe('The terminal’s id from `terminal_list`. Optional when only one is open.')

const terminalTools = () => [
  tool(
    'terminal_list',
    'Lists the terminals the user has open in this task: each one’s id, folder, and the command it is running.',
    {},
    async () => {
      const shells = await listShells()
      return text(shells.length ? shells.map(describeShell).join('\n') : 'The user has no terminal open in this task.')
    },
    LOOKS,
  ),
  tool(
    'terminal_read',
    'Reads what a terminal the user has open shows, as plain text: a dev server’s logs, a build’s errors, a command’s output.',
    {
      id: terminalId,
      lines: z.number().int().min(1).max(2000).optional().describe(`How many of the last lines. ${READ_LINES} by default.`),
    },
    async ({ id, lines }) => text((await readShell((await findShell(id)).id, lines ?? READ_LINES)) || '(nothing on screen)'),
    LOOKS,
  ),
  tool(
    'terminal_type',
    'Types text into a terminal the user has open (for your own commands, use your own shell instead), then presses Enter unless `enter` is false, and returns what the terminal shows. If a program is running there, it gets the text (single keys such as Metro’s "r" need `enter: false`).',
    {
      id: terminalId,
      text: z.string().min(1).max(20_000),
      enter: z.boolean().optional().describe('Press Enter after the text. True by default.'),
    },
    async ({ id, text: typed, enter }) => {
      const shell = await findShell(id)
      await typeInShell(shell.id, `${typeable(typed).replace(/\n/g, '\r')}${enter === false ? '' : '\r'}`)
      return answer(shell.id)
    },
  ),
  tool(
    'terminal_press_key',
    'Presses one key in a terminal the user has open, such as ctrl+c to stop what is running, and returns what the terminal shows.',
    { id: terminalId, key: z.enum(Object.keys(KEYS) as [Key, ...Key[]]) },
    async ({ id, key }) => {
      const shell = await findShell(id)
      await typeInShell(shell.id, KEYS[key])
      return answer(shell.id)
    },
  ),
]

// ---- Desktop ----

/** What the screen needs after input before a picture shows its effect. */
const SETTLE_MS = 700
/** Agents give a tool about a minute; installing the desktop can take longer. */
const START_WAIT_MS = 45_000
/** A browser window takes longer to come up. */
const OPEN_MS = 3_000

const point = { x: z.number().min(0), y: z.number().min(0) }

const desktopTools = () => {
  /** The last screenshot the agent saw: its clicks are in that picture's pixels. */
  let seen: { screen: Size; shown: Size } | null = null

  const look = async (): Promise<Result> => {
    const { base64, screen, shown } = await screenshot()
    seen = { screen, shown }
    return {
      content: [
        { type: 'image', data: base64, mimeType: 'image/jpeg' },
        { type: 'text', text: `The screen, ${shown.width}x${shown.height}.` },
      ],
    }
  }
  const lookAfter = async (ms: number) => {
    await Bun.sleep(ms)
    return look()
  }
  /** A point in the last screenshot, in the screen's own pixels. */
  const onScreen = async (x: number, y: number) => {
    if (!seen) throw new Error('Take a screenshot first: positions are in its pixels.')
    const { screen, shown } = seen
    // The user's viewer resizes the screen to its panel: what was seen may have moved.
    const now = await screenSize()
    if (now.width !== screen.width || now.height !== screen.height)
      throw new Error('The screen changed size since your last screenshot. Take another one.')
    if (x >= shown.width || y >= shown.height)
      throw new Error(`(${x}, ${y}) is outside the screenshot, which is ${shown.width}x${shown.height}.`)
    return { x: (x * screen.width) / shown.width, y: (y * screen.height) / shown.height }
  }

  return [
    tool(
      'desktop_start',
      'Turns the desktop on (it does nothing if it is on) and returns a screenshot. The first time can take a minute or more, where it has to be installed.',
      {},
      async () => {
        const up = await Promise.race([startDesktop().then(() => true), Bun.sleep(START_WAIT_MS).then(() => false)])
        return up ? look() : text('The desktop is still being set up. Call desktop_start again to go on waiting.')
      },
    ),
    tool(
      'desktop_screenshot',
      'Takes a screenshot of the desktop. Positions for the other desktop tools are in its pixels.',
      {},
      look,
      LOOKS,
    ),
    tool(
      'desktop_open_url',
      'Opens a page in the desktop’s browser (Chromium) and returns a screenshot. A server you run in this sandbox is at http://localhost:<port>.',
      {
        url: z
          .string()
          .regex(/^https?:\/\//i, 'Must start with http:// or https://')
          .max(4000),
      },
      async ({ url }) => {
        await openPage(url)
        return lookAfter(OPEN_MS)
      },
    ),
    tool(
      'desktop_click',
      'Clicks at a point on the desktop and returns a screenshot.',
      { ...point, button: z.enum(['left', 'middle', 'right']).optional(), double: z.boolean().optional() },
      async ({ x, y, button, double }) => {
        await act({ type: 'click', ...(await onScreen(x, y)), button, double })
        return lookAfter(SETTLE_MS)
      },
    ),
    tool(
      'desktop_drag',
      'Drags from one point to another on the desktop and returns a screenshot.',
      { ...point, to_x: z.number().min(0), to_y: z.number().min(0) },
      async ({ x, y, to_x, to_y }) => {
        const [from, to] = [await onScreen(x, y), await onScreen(to_x, to_y)]
        await act({ type: 'drag', ...from, toX: to.x, toY: to.y })
        return lookAfter(SETTLE_MS)
      },
    ),
    tool(
      'desktop_scroll',
      'Scrolls at a point on the desktop and returns a screenshot.',
      {
        ...point,
        notches: z
          .number()
          .int()
          .min(-50)
          .max(50)
          .describe('Mouse wheel notches: down when positive, up when negative. 5 is about half a page.'),
      },
      async ({ x, y, notches }) => {
        if (notches) await act({ type: 'scroll', ...(await onScreen(x, y)), dy: notches })
        return lookAfter(SETTLE_MS)
      },
    ),
    tool(
      'desktop_type',
      'Types text on the desktop, wherever the focus is, and returns a screenshot.',
      { text: z.string().min(1).max(5000) },
      async ({ text: typed }) => {
        await act({ type: 'type', text: typeable(typed) })
        return lookAfter(SETTLE_MS)
      },
    ),
    tool(
      'desktop_press_key',
      'Presses keys on the desktop, in order, and returns a screenshot: "Return", "ctrl+l", "ctrl+a BackSpace", "Page_Down" (X11 key names).',
      {
        keys: z
          .string()
          .regex(/^[A-Za-z0-9_+]+( [A-Za-z0-9_+]+)*$/, 'X11 key names, separated by single spaces')
          .max(200),
      },
      async ({ keys }) => {
        await act({ type: 'key', keys })
        return lookAfter(SETTLE_MS)
      },
    ),
  ]
}

// ---- Links ----

const linkTools = () => [
  tool(
    'preview_link',
    'Gives the public https link to a server running in this sandbox, by its port. It opens on any device, such as the user’s phone, with no tunnel. It stays the same for as long as this sandbox exists. WebSockets work too.',
    { port: z.number().int().min(1).max(65535).describe('The port the server listens on, on localhost.') },
    async ({ port }) =>
      text(
        `${await previewLink(port)}\n\nOpens http://localhost:${port} in this sandbox. Anyone with the link can open it, without signing in.`,
      ),
    LOOKS,
  ),
]

// ---- For the agents ----

const TERMINAL_INSTRUCTIONS = [
  'terminal_*: the terminals the user has open in this task, in the same sandbox you work in. Use them to read what the user is running (a dev server’s logs, say) and to act in it when that is what is needed.',
  'For your own commands, use your own shell instead: the user is working in these.',
].join(' ')
const DESKTOP_INSTRUCTIONS = [
  'desktop_*: a Linux desktop with a browser in this sandbox, which the user can watch live in Lunal’s Desktop view. Use it to see and try what you build: start it, open the page, look, click through it.',
  'You share its one mouse and keyboard with the user, so look again if something isn’t where you left it.',
].join(' ')

const LINK_INSTRUCTIONS = [
  'preview_link: the public link to a port in this sandbox. The user’s own devices can’t reach this sandbox’s localhost or its IP address, so use it instead of a tunnel (ngrok, expo --tunnel) when something outside needs to: the user’s phone, a webhook, or a mobile app’s API address.',
  'Expo on its usual port, 8081, already has it: the QR code it prints works on the user’s phone. On another port, start it with EXPO_PACKAGER_PROXY_URL set to that port’s link. An app on the phone also needs the link, not localhost, for any API it calls in this sandbox.',
  'Don’t put a link in committed files: it is for this sandbox only, and whoever has it can open the server.',
].join(' ')

const PLAN_REFUSAL =
  'Plan mode: you can look (terminal_list, terminal_read, desktop_screenshot, preview_link), but not type, click or start anything. Describe it instead.'

/** The desktop is Linux only. */
const hasDesktop = () => process.platform === 'linux'

export interface LunalTool {
  name: string
  description: string
  shape: z.ZodRawShape
  /** Its input as JSON Schema. */
  schema: Json
  looks: boolean
  /** Checks the input and runs it. Never throws: what went wrong is the answer. */
  run(args: unknown): Promise<Result>
}

/** The tools for one conversation (they remember its last screenshot). In plan access, only those that look work. */
export const lunalTools = (access: () => AccessMode): LunalTool[] =>
  [...terminalTools(), ...linkTools(), ...(hasDesktop() ? desktopTools() : [])].map(({ name, description, shape, looks = false, run }) => {
    const input = z.object(shape)
    const { $schema: _, ...schema } = z.toJSONSchema(input, { io: 'input' }) as Json
    return {
      name,
      description,
      shape,
      schema,
      looks,
      async run(args) {
        if (!looks && access() === 'plan') return failed(PLAN_REFUSAL)
        const parsed = input.safeParse(args ?? {})
        if (!parsed.success) return failed(z.prettifyError(parsed.error))
        try {
          return await run(parsed.data as never)
        } catch (error) {
          return failed(error instanceof Error ? error.message : String(error))
        }
      },
    }
  })

/** The tools as an MCP server, for one client. */
export const lunalServer = (access: () => AccessMode) =>
  createSdkMcpServer({
    name: SERVER,
    instructions: [TERMINAL_INSTRUCTIONS, LINK_INSTRUCTIONS, ...(hasDesktop() ? [DESKTOP_INSTRUCTIONS] : [])].join('\n\n'),
    tools: lunalTools(access).map(({ name, description, shape, looks, run }) => ({
      name,
      description,
      inputSchema: shape,
      // Codex asks by these hints: only for what doesn't just look.
      annotations: { readOnlyHint: looks, destructiveHint: !looks, openWorldHint: false },
      handler: run,
    })),
    alwaysLoad: true,
  })

const NAMES = [
  'terminal_list',
  'terminal_read',
  'terminal_type',
  'terminal_press_key',
  'preview_link',
  'desktop_start',
  'desktop_screenshot',
  'desktop_open_url',
  'desktop_click',
  'desktop_drag',
  'desktop_scroll',
  'desktop_type',
  'desktop_press_key',
] as const
export type LunalToolName = (typeof NAMES)[number]

/** The ones that only look: they never ask. */
export const LOOKING_TOOLS: LunalToolName[] = ['terminal_list', 'terminal_read', 'preview_link', 'desktop_screenshot']

/**
 * Which of these an agent means, however it spells it: `mcp__lunal__terminal_read`,
 * `lunal_terminal_read`, `lunal: terminal read`, `terminal_read (lunal MCP Server)`,
 * or just the name. Null for any other tool: the name has to come first, as
 * what follows can be the agent's own words.
 */
export const lunalToolName = (spelled: string): LunalToolName | null => {
  const match =
    /^(?:Running: )?@?(?:mcp_{1,2})?(?:lunal(?:__|[-_/.:]) ?)?((?:terminal|desktop|preview)[ _][a-z_ ]+?)(?=$|\s*[(:{]|\s\W)/i.exec(
      spelled.trim(),
    )
  const name = match?.[1]!.trim().toLowerCase().replace(/ /g, '_')
  return NAMES.find((known) => known === name) ?? null
}

/** One of these as a step: the web shows it in words, by its source and name. Null for any other tool. */
export const lunalStep = (spelled: string, input: unknown): Extract<StepBody, { kind: 'tool' }> | null => {
  const name = lunalToolName(spelled)
  if (!name) return null
  const cut = name.indexOf('_')
  return { kind: 'tool', source: name.slice(0, cut), name: name.slice(cut + 1), input: input ?? {}, output: '' }
}

/**
 * Whether one of these can go ahead without asking the user, for an agent that
 * asks: it only looks, or this is plan access, where the tool itself refuses
 * and tells the agent why. False for any other tool.
 */
export const goesAhead = (spelled: string, access: AccessMode) => {
  const name = lunalToolName(spelled)
  return name !== null && (LOOKING_TOOLS.includes(name) || access === 'plan')
}

/** What a permission request shows for one of these, or null for any other tool. What the agent didn't say is named as such. */
export const describeLunalTool = (spelled: string, raw: unknown): string | null => {
  const name = lunalToolName(spelled)
  if (!name) return null
  const input = (raw && typeof raw === 'object' ? raw : {}) as Json
  const said = (key: string) => (input[key] === undefined ? '(the agent didn’t say what)' : typeable(String(input[key])))
  const spot = (x: string, y: string) =>
    input[x] === undefined || input[y] === undefined ? '(the agent didn’t say where)' : `(${Number(input[x])}, ${Number(input[y])})`
  const at = spot('x', 'y')
  const inTerminal = typeof input.id === 'string' ? `terminal ${typeable(input.id).slice(0, SHORT)}` : 'your terminal'
  switch (name) {
    case 'terminal_list':
      return 'See your open terminals'
    case 'terminal_read':
      return `Read ${inTerminal}`
    case 'terminal_type':
      return `Type in ${inTerminal}${input.enter === false ? ' (without Enter)' : ''}:\n${said('text')}`
    case 'terminal_press_key':
      return `Press ${said('key')} in ${inTerminal}`
    case 'preview_link':
      return `Get the public link to port ${said('port')}`
    case 'desktop_start':
      return 'Start the desktop'
    case 'desktop_screenshot':
      return 'Look at the desktop'
    case 'desktop_open_url':
      return `Open in the desktop’s browser:\n${said('url')}`
    case 'desktop_click':
      return `${input.double ? 'Double-click' : 'Click'} on the desktop at ${at}`
    case 'desktop_drag':
      return `Drag on the desktop from ${at} to ${spot('to_x', 'to_y')}`
    case 'desktop_scroll':
      return `Scroll on the desktop at ${at}`
    case 'desktop_type':
      return `Type on the desktop:\n${said('text')}`
    case 'desktop_press_key':
      return `Press ${said('keys')} on the desktop`
  }
}
