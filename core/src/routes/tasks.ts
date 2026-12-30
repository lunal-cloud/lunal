import { Router, type Request } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { SEARCH_QUERY_MAX, searchTasks } from '../services/task-search.js'
import {
  desktopInUse,
  desktopAction,
  desktopScreenshot,
  readyScreen,
  prepareDesktop,
  startDesktop,
  stopDesktop,
  type DesktopSession,
} from '../services/desktop-service.js'
import { createEntry, deleteEntries, listFiles, readFile, renameEntry, writeFile } from '../services/file-service.js'
import { fileIndex, replaceInFiles, searchFiles, searchQuery } from '../services/search-service.js'
import { discardFiles, getGitState, gitOperation, readGitVersion, runGit, stageFiles } from '../services/git-service.js'
import { reachablePreview } from '../services/preview-lan.js'
import { openPreview } from '../services/preview-service.js'
import { listTaskTerminals } from '../services/terminal-service.js'
import { BRANCH_PATTERN, REPO_PATTERN } from '../services/github-service.js'
import { MACHINE_SIZES, SANDBOX_OSES } from '../sandbox/types.js'
import { HttpError } from '../lib/http-error.js'
import { contentTypeFor, isMediaType, MEDIA_TYPE_MAX } from '../lib/media-type.js'
import { watchChat } from '../services/agent-run-service.js'
import {
  getAttachment,
  answerAgent,
  chatStatus,
  closeChat,
  createChat,
  createTask,
  deleteTask,
  getTask,
  listTasks,
  prepareMessage,
  prepareTask,
  sendMessage,
  stopChat,
  toTaskDto,
  toTaskSummary,
  updateTask,
} from '../services/task-service.js'
import { layoutState, saveTaskLayout } from '../services/task-layout.js'

export const tasksRouter = Router()
tasksRouter.use(requireAuth)

const idParam = z.object({ id: z.string().min(1).max(64) })
const prompt = z.string().trim().min(1).max(100_000)
const model = z.string().trim().max(128)
const effort = z.string().trim().max(16)
/** How much the agent may do without asking. */
const access = z.enum(['full', 'confirm', 'plan'])
/** Files sent with a prompt: up to 10, 5 MB each, 10 MB together (base64 is a third bigger). */
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
const MAX_ATTACHMENTS_BYTES = 10 * 1024 * 1024
const attachments = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(255),
      // Empty means unknown (stored as application/octet-stream). Only spaces and tabs are trimmed: other
      // characters around it (a line break, say) make it not a media type.
      mime: z
        .string()
        .overwrite((mime) => mime.replace(/^[ \t]+|[ \t]+$/g, ''))
        .max(MEDIA_TYPE_MAX)
        .refine((mime) => mime === '' || isMediaType(mime), 'Invalid file type.'),
      base64: z.string().max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4, 'Each file can be up to 5 MB.'),
    }),
  )
  .max(10, 'Up to 10 files at a time.')
  .refine(
    (files) => files.reduce((sum, file) => sum + Math.floor((file.base64.length * 3) / 4), 0) <= MAX_ATTACHMENTS_BYTES,
    'Files can be up to 10 MB together.',
  )
const chatParams = idParam.extend({ chatId: z.string().min(1).max(64) })

tasksRouter.get('/', async (req, res) => {
  const { archived, limit, environments } = z
    .object({
      archived: z.enum(['true', 'false']).default('false'),
      limit: z.coerce.number().int().min(1).max(500).optional(),
      /** Only tasks in these environments: ids, separated by commas. */
      environments: z
        .string()
        .max(10_000)
        .transform((ids) => ids.split(',').filter(Boolean))
        .optional(),
    })
    .parse(req.query)
  const tasks = await listTasks(req.user!.id, { archived: archived === 'true', limit, environmentIds: environments })
  res.json({ data: tasks.map(toTaskSummary) })
})

/** Threads whose title or messages have every word of `q`: title matches first, then message matches with a snippet. */
tasksRouter.get('/search', async (req, res) => {
  const { q, limit } = z
    .object({ q: z.string().trim().min(2).max(SEARCH_QUERY_MAX), limit: z.coerce.number().int().min(1).max(50).default(30) })
    .parse(req.query)
  res.json({ data: await searchTasks(req.user!.id, q, limit) })
})

/** Creates the task and starts getting its sandbox ready in the background. Poll GET /:id while it's RUNNING. */
tasksRouter.post('/', async (req, res) => {
  const body = z
    .object({
      environmentId: z.string().min(1).max(64).optional(),
      repo: z.string().regex(REPO_PATTERN, 'Use the owner/name form.').optional(),
      branch: z.string().regex(BRANCH_PATTERN, 'Invalid branch name.').optional(),
      size: z.enum(MACHINE_SIZES).optional(),
      os: z.enum(SANDBOX_OSES).optional(),
      prompt,
      sandboxCredentialId: z.string().min(1).max(64).optional(),
      agentCredentialId: z.string().min(1).max(64).optional(),
      model: model.optional(),
      effort: effort.optional(),
      access: access.optional(),
      attachments: attachments.optional(),
      id: z
        .string()
        .regex(/^c[a-z0-9]{20,31}$/)
        .optional(),
    })
    .refine((body) => body.environmentId || body.repo, 'Pick an environment.')
    .parse(req.body)
  res.status(201).json({ data: toTaskDto(await createTask(req.user!.id, body, req.user)) })
})

/**
 * A new task is being typed: starts getting its sandbox ready, for POST / with
 * the same picks to take. Send it again now and then while they type. Only
 * makes things quicker, so what's in the way of it isn't an error here.
 */
tasksRouter.post('/prepare', async (req, res) => {
  const body = z
    .object({
      environmentId: z.string().min(1).max(64),
      branch: z.string().regex(BRANCH_PATTERN, 'Invalid branch name.').optional(),
      size: z.enum(MACHINE_SIZES).optional(),
      os: z.enum(SANDBOX_OSES).optional(),
      sandboxCredentialId: z.string().min(1).max(64).optional(),
      agentCredentialId: z.string().min(1).max(64).optional(),
    })
    .parse(req.body)
  const preparing = await prepareTask(req.user!.id, body, req.user!).catch((error: unknown) => {
    if (error instanceof HttpError) return false
    throw error
  })
  res.status(202).json({ data: { preparing } })
})

/**
 * A message is being typed in a chat: wakes the task's sandbox and starts the
 * chat's agent, with the picks the message would go with. Like /prepare, for
 * a task that's there: send it again now and then while they type.
 */
tasksRouter.post('/:id/prepare', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z
    .object({
      chatId: z.string().min(1).max(64).optional(),
      model: model.optional(),
      effort: effort.optional(),
      access: access.optional(),
      agentCredentialId: z.string().min(1).max(64).optional(),
    })
    .parse(req.body ?? {})
  const preparing = await prepareMessage(req.user!.id, id, body, req.user!).catch((error: unknown) => {
    if (error instanceof HttpError) return false
    throw error
  })
  res.status(202).json({ data: { preparing } })
})

tasksRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: toTaskDto(await getTask(req.user!.id, id)) })
})

// The shells running in the task's sandbox (reopened or start-script ones too), for the browser's terminal tabs.
tasksRouter.get('/:id/terminals', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await listTaskTerminals(req.user!.id, id) })
})

// A sent file's bytes, for showing a picture in the chat. Its contents never change.
tasksRouter.get('/:id/attachments/:attachmentId', async (req, res) => {
  const { id, attachmentId } = z.object({ id: z.string().min(1).max(64), attachmentId: z.string().min(1).max(64) }).parse(req.params)
  const file = await getAttachment(req.user!.id, id, attachmentId)
  res.setHeader('Content-Type', contentTypeFor(file.mime))
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  res.send(Buffer.from(file.data))
})

tasksRouter.post('/:id/messages', async (req, res) => {
  const { id } = idParam.parse(req.params)
  // Without chatId, to the task's first chat. While that chat runs, the message steers its run.
  const body = z
    .object({
      prompt,
      model: model.optional(),
      effort: effort.optional(),
      access: access.optional(),
      chatId: z.string().min(1).max(64).optional(),
      /** A new chat's harness (agent key). */
      agentCredentialId: z.string().min(1).max(64).optional(),
      attachments: attachments.optional(),
      reuseAttachments: z.array(z.string().min(1).max(64)).max(10).optional(),
      /** For a message that steers a running chat: how the app finds it in the run. */
      steerId: z
        .string()
        .regex(/^[A-Za-z0-9-]{8,64}$/)
        .optional(),
      /** While that chat runs: its agent drops what it's doing for this, instead of getting to it at its next step. */
      now: z.boolean().optional(),
    })
    .parse(req.body)
  const { task, steered } = await sendMessage(req.user!.id, id, body, req.user)
  // steered: it went to the chat's running agent (it shows in that run), not as a new prompt.
  res.status(201).json({ data: toTaskDto(task), steered })
})

/** Stops the chat's agent. */
tasksRouter.post('/:id/stop', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const { chatId } = z.object({ chatId: z.string().min(1).max(64) }).parse(req.body)
  res.json({ data: toTaskDto(await stopChat(req.user!.id, id, chatId)) })
})

const requestReply = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('permission'), decision: z.enum(['allow', 'allow-always', 'deny']) }),
  z.object({ kind: z.literal('choice'), chosen: z.array(z.string().max(500)).max(50) }),
  z.object({ kind: z.literal('text'), text: z.string().max(20_000) }),
])

/** Answers a permission or a question the agent is waiting on. */
tasksRouter.post('/:id/chats/:chatId/reply', async (req, res) => {
  const { id, chatId } = chatParams.parse(req.params)
  const body = z.object({ requestId: z.string().min(1).max(500), reply: requestReply }).parse(req.body)
  await answerAgent(req.user!.id, id, chatId, body.requestId, body.reply)
  res.status(204).end()
})

/**
 * The chat's run as it happens, as server-sent events: `run` with the run so
 * far and its message, then an `event` for each agent event, then `end`. A
 * reply still being readied (sandbox, agent) has no run yet: the stream waits
 * for it, so a page that opens it right after sending misses nothing, even in
 * a background tab. Just `end` when the chat isn't running.
 */
tasksRouter.get('/:id/chats/:chatId/live', async (req, res) => {
  const { id, chatId } = chatParams.parse(req.params)
  await chatStatus(req.user!.id, id, chatId)
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  let open = true
  let stop = () => {}
  const send = (event: string, data: unknown) => open && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  // Comments keep proxies from closing a quiet stream (a long setup is quiet too).
  const heartbeat = setInterval(() => open && res.write(': \n\n'), 15_000)
  const end = () => {
    if (!open) return
    send('end', null)
    open = false
    clearInterval(heartbeat)
    stop()
    res.end()
  }
  req.on('close', () => {
    open = false
    clearInterval(heartbeat)
    stop()
  })
  stop = watchChat(chatId, (event) => {
    if (event.type === 'closed') end()
    else if (event.type === 'started') send('run', { messageId: event.messageId, run: event.state })
    else send('event', event)
  })
  // Asked after listening, so a reply that ends meanwhile can't slip by unheard.
  if (open && (await chatStatus(req.user!.id, id, chatId).catch(() => null)) !== 'RUNNING') end()
})

/** Opens a new chat (tab): a fresh agent session in the task's sandbox. */
tasksRouter.post('/:id/chats', async (req, res) => {
  const { id } = idParam.parse(req.params)
  // The id the app made for it, like a new task's.
  const body = z
    .object({
      id: z
        .string()
        .regex(/^c[a-z0-9]{20,31}$/)
        .optional(),
    })
    .parse(req.body ?? {})
  res.status(201).json({ data: toTaskDto(await createChat(req.user!.id, id, body.id)) })
})

/** Closes a chat and deletes its messages. */
tasksRouter.delete('/:id/chats/:chatId', async (req, res) => {
  const { id, chatId } = chatParams.parse(req.params)
  res.json({ data: toTaskDto(await closeChat(req.user!.id, id, chatId)) })
})

tasksRouter.patch('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      archived: z.boolean().optional(),
      pinned: z.boolean().optional(),
    })
    .parse(req.body)
  res.json({ data: toTaskDto(await updateTask(req.user!.id, id, body)) })
})

/** What the task's page has open, for the next visit anywhere. */
tasksRouter.put('/:id/layout', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await saveTaskLayout(req.user!.id, id, layoutState.parse(req.body)) })
})

const filePath = z.string().max(4096)

/** One directory level of the repo in the task's sandbox, plus git's changed paths. */
tasksRouter.get('/:id/files', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const { path } = z.object({ path: filePath.optional() }).parse(req.query)
  res.json({ data: await listFiles(req.user!.id, id, { path }) })
})

/** Every file's path, for Quick Open. */
tasksRouter.get('/:id/files/index', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await fileIndex(req.user!.id, id) })
})

/** Search across files (ripgrep). */
tasksRouter.get('/:id/files/search', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await searchFiles(req.user!.id, id, searchQuery.parse(req.query)) })
})

/** Replace All: in every matching file, or the given ones. */
tasksRouter.post('/:id/files/replace', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = searchQuery
    .extend({
      replace: z.string().max(10_000),
      paths: z.array(filePath.min(1)).max(500).optional(),
    })
    .parse(req.body)
  res.json({ data: await replaceInFiles(req.user!.id, id, body) })
})

tasksRouter.get('/:id/files/content', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const { path } = z.object({ path: filePath.min(1) }).parse(req.query)
  res.json({ data: await readFile(req.user!.id, id, { path }) })
})

tasksRouter.put('/:id/files/content', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ path: filePath.min(1), content: z.string() }).parse(req.body)
  res.json({ data: await writeFile(req.user!.id, id, body) })
})

const reachableDesktop = async (req: Request, session: DesktopSession) => {
  const [url, directUrl] = await Promise.all([
    reachablePreview(req, session.url),
    session.directUrl ? reachablePreview(req, session.directUrl) : undefined,
  ])
  return { ...session, url, ...(directUrl && { directUrl }) }
}

/** Even, as its video needs. */
const screenEdge = z
  .number()
  .int()
  .min(200)
  .max(7680)
  .transform((edge) => edge - (edge % 2))
const desktopSchema = z.object({
  video: z.boolean().default(false),
  size: z.object({ width: screenEdge, height: screenEdge }).optional(),
})

/** Starts the task's desktop and returns the link to its viewer. */
tasksRouter.post('/:id/desktop', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await reachableDesktop(req, await startDesktop(req.user!.id, id, desktopSchema.parse(req.body ?? {}))) })
})

/** Someone is looking at the desktop's page with it off: the same, to be there at once when it's turned on. Null when it isn't to be. */
tasksRouter.post('/:id/desktop/prepare', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const options = desktopSchema.extend({ wake: z.boolean().default(false) }).parse(req.body ?? {})
  const session = await prepareDesktop(req.user!.id, id, req.user!, options)
  res.json({ data: session && (await reachableDesktop(req, session)) })
})

/** A Windows sandbox's screen in Lunal's viewer, or null while it isn't ready. */
tasksRouter.post('/:id/desktop/screen', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const session = await readyScreen(req.user!.id, id)
  res.json({ data: session && (await reachableDesktop(req, session)) })
})

/** The page says someone is on the desktop: it counts as use of the sandbox. */
tasksRouter.post('/:id/desktop/active', async (req, res) => {
  const { id } = idParam.parse(req.params)
  await desktopInUse(req.user!.id, id)
  res.status(204).end()
})

/** Shuts the task's desktop down, with everything open on it. */
tasksRouter.delete('/:id/desktop', async (req, res) => {
  const { id } = idParam.parse(req.params)
  await stopDesktop(req.user!.id, id)
  res.status(204).end()
})

/** Computer use: a screenshot of the desktop. */
tasksRouter.get('/:id/desktop/screenshot', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await desktopScreenshot(req.user!.id, id) })
})

const coordinate = z.number().finite()
const desktopActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('click'),
    x: coordinate,
    y: coordinate,
    button: z.enum(['left', 'middle', 'right']).optional(),
    double: z.boolean().optional(),
  }),
  z.object({ type: z.literal('move'), x: coordinate, y: coordinate }),
  z.object({ type: z.literal('drag'), x: coordinate, y: coordinate, toX: coordinate, toY: coordinate }),
  z.object({ type: z.literal('scroll'), x: coordinate, y: coordinate, dy: z.number().finite() }),
  z.object({ type: z.literal('type'), text: z.string().min(1).max(5000) }),
  // xdotool key names: "ctrl+l", "Return", "ctrl+shift+t Tab".
  z.object({ type: z.literal('key'), keys: z.string().regex(/^[A-Za-z0-9_+ ]{1,200}$/) }),
])

/** Computer use: one mouse or keyboard action on the desktop. */
tasksRouter.post('/:id/desktop/actions', async (req, res) => {
  const { id } = idParam.parse(req.params)
  await desktopAction(req.user!.id, id, desktopActionSchema.parse(req.body))
  res.status(204).end()
})

/** The explorer: a new empty file or folder. */
tasksRouter.post('/:id/files/create', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ path: filePath.min(1), kind: z.enum(['file', 'dir']) }).parse(req.body)
  res.json({ data: await createEntry(req.user!.id, id, body) })
})

/** The explorer: rename or move a file or folder. */
tasksRouter.post('/:id/files/rename', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ from: filePath.min(1), to: filePath.min(1) }).parse(req.body)
  res.json({ data: await renameEntry(req.user!.id, id, body) })
})

/** The explorer: delete files and folders. */
tasksRouter.post('/:id/files/delete', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ paths: z.array(filePath.min(1)).min(1).max(200) }).parse(req.body)
  res.json({ data: await deleteEntries(req.user!.id, id, body) })
})

/** Source control: each repo's branch, how far it's ahead of what's pushed, and recent commits. */
tasksRouter.get('/:id/git', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: await getGitState(req.user!.id, id) })
})

/** A file as git has it (HEAD or the index), for the diff view. */
tasksRouter.get('/:id/git/file', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const query = z.object({ path: filePath.min(1), ref: z.enum(['HEAD', 'index']) }).parse(req.query)
  res.json({ data: await readGitVersion(req.user!.id, id, query) })
})

const repoName = z.string().min(3).max(200)

/** Runs a git operation (commit, push, pull, branch, stash, tags…) on one of the task's repos. Returns git's output. */
tasksRouter.post('/:id/git/run', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ repo: repoName, operation: gitOperation }).parse(req.body)
  res.json({ data: await runGit(req.user!.id, id, body) })
})

const gitPaths = z.array(z.string().min(1).max(4096)).min(1).max(1000)

tasksRouter.post('/:id/git/stage', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ repo: repoName, paths: gitPaths, stage: z.boolean() }).parse(req.body)
  res.json({ data: await stageFiles(req.user!.id, id, body) })
})

tasksRouter.post('/:id/git/discard', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z.object({ repo: repoName, paths: gitPaths }).parse(req.body)
  res.json({ data: await discardFiles(req.user!.id, id, body) })
})

tasksRouter.delete('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  await deleteTask(req.user!.id, id)
  res.status(204).end()
})

/** The preview link for a port in the task's sandbox. */
tasksRouter.post('/:id/preview', async (req, res) => {
  const { id } = idParam.parse(req.params)
  const { port } = z.object({ port: z.number().int().min(1).max(65535) }).parse(req.body)
  const preview = await openPreview(req.user!.id, id, port)
  res.json({ data: { ...preview, url: await reachablePreview(req, preview.url) } })
})
