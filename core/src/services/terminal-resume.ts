import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { isServerCommand, type TerminalInfo } from '@lunal/shared'
import { Prisma, type Environment, type Sandbox } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { callDaemon, daemonStatus } from './daemon-gateway.js'
import { callSandbox } from './daemon-service.js'
import { environmentRepoScripts, environmentVars, splitRepoFolderKey } from './environment-service.js'
import { sandboxRepos } from './repo-service.js'
import { liveSharedVars } from './sandbox-vars.js'
import { INSTALL_MARKER } from './snapshot-service.js'

/*
 * What was running in a task's sandbox comes back in the next one:
 *
 * - Its terminals. Saved with the work (`captureTerminals`): each one's id,
 *   folder, running command and recent output. Opened again with the same id
 *   (so the browser's tab finds it), the old output above a note, and the
 *   command again once dependencies are in: run if it's a server, else typed
 *   at the prompt for the user to start.
 * - The environment's start scripts (a dev server…): each in a terminal of its
 *   own, every time the sandbox's daemon starts (a new sandbox, a restored one,
 *   one woken without its processes), and once otherwise, however many
 *   messages follow; a terminal closed on purpose stays closed until then.
 */

/** Servers and watchers run again on their own, unless they could change something outside the sandbox or delete things: those wait for the user. */
const RISKY = /\b(rm|deploy|publish|push|migrate|reset|drop|delete|destroy|release|kill)\b/i

const NOTE =
  '\r\n\x1b[0m\x1b[?1049l\x1b[2m── Your sandbox was saved and started again. This is a new shell in the same folder. ──\x1b[0m\r\n'

/** A UUID from a name, so a start script's terminal keeps the same id (and browser tab) from one sandbox to the next. */
const stableId = (name: string) => {
  const hex = createHash('sha256').update(name).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * The sandbox's terminals and what each is doing, for saving with its work.
 * Start-script terminals are left out: those start again by themselves. Null
 * when the sandbox's daemon isn't connected or can't say (an older one).
 */
export const captureTerminals = async (sandboxId: string): Promise<Prisma.InputJsonValue | null> => {
  if (!daemonStatus(sandboxId).connected) return null
  const list: TerminalInfo[] | null = await callDaemon(sandboxId, 'terminal.list', { history: true }).catch(() => null)
  const kept = list?.filter((terminal) => terminal.kind !== 'start')
  return kept?.length ? (kept as unknown as Prisma.InputJsonValue) : null
}

const savedList = (value: Prisma.JsonValue | null): TerminalInfo[] =>
  Array.isArray(value)
    ? (value as unknown as TerminalInfo[]).filter((terminal) => terminal && typeof terminal.id === 'string').slice(0, 10)
    : []

/** Opens a new sandbox's terminals again from the task's saved ones, and forgets them. */
export const reopenTerminals = async (userId: string, taskId: string, sandbox: Sandbox) => {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { savedTerminals: true } })
  const saved = savedList(task?.savedTerminals ?? null)
  if (!saved.length) return
  await prisma.task.update({ where: { id: taskId }, data: { savedTerminals: Prisma.DbNull } })
  const env = await liveSharedVars(sandbox.id).catch(() => ({}))
  for (const terminal of saved) {
    const command = terminal.command?.trim() || undefined
    const history = Buffer.concat([Buffer.from(terminal.history ?? '', 'base64'), Buffer.from(NOTE)]).toString('base64')
    await callSandbox(userId, sandbox.id, 'terminal.open', {
      id: terminal.id,
      cols: 120,
      rows: 30,
      cwd: terminal.cwd ?? sandbox.repoPath ?? undefined,
      env,
      history,
      run: command,
      enter: !!command && isServerCommand(command) && !RISKY.test(command),
      waitFor: INSTALL_MARKER,
      unseen: true,
    }).catch((error: unknown) => console.warn('[terminal] reopen failed', terminal.id, error instanceof Error ? error.message : error))
  }
}

/** One start script: where it runs and what. */
interface StartStep {
  key: string
  script: string
  cwd: string
}

const startSteps = (sandbox: Sandbox, environment: Environment): StartStep[] => {
  const steps: StartStep[] = []
  const workspace = sandbox.repoPath ?? '/home/user'
  if (environment.startScript.trim()) steps.push({ key: 'env', script: environment.startScript, cwd: workspace })
  const repos = sandboxRepos(sandbox)
  for (const [key, scripts] of Object.entries(environmentRepoScripts(environment))) {
    if (!scripts.start.trim()) continue
    const split = splitRepoFolderKey(key)
    const repo = split && repos.find((candidate) => candidate.fullName.toLowerCase() === split.repo.toLowerCase())
    if (!repo) continue
    steps.push({ key, script: scripts.start, cwd: split.folder ? posix.join(repo.path, split.folder) : repo.path })
  }
  return steps
}

/**
 * Runs the environment's start scripts, each in its own terminal, unless
 * they already ran since the sandbox's daemon started. Never fails the run:
 * a script that can't start says so in its terminal, or the logs.
 */
export const runStartScripts = async (userId: string, taskId: string, sandbox: Sandbox, environment: Environment | null) => {
  if (!environment) return
  const steps = startSteps(sandbox, environment)
  if (!steps.length) return
  const env = { ...(await liveSharedVars(sandbox.id).catch(() => ({}))), ...environmentVars(environment) }
  for (const [i, step] of steps.entries()) {
    const single = !step.script.trim().includes('\n')
    let run = step.script.trim()
    if (!single) {
      // Longer scripts go in a file the terminal runs.
      const path = `/tmp/lunal-start-${i}.sh`
      await callSandbox(userId, sandbox.id, 'fs.write', { path, base64: Buffer.from(step.script).toString('base64') })
      run = `bash ${path}`
    }
    await callSandbox(userId, sandbox.id, 'terminal.open', {
      id: stableId(`${taskId}:start:${step.key}`),
      cols: 120,
      rows: 30,
      cwd: step.cwd,
      env,
      kind: 'start',
      run,
      waitFor: INSTALL_MARKER,
      unseen: true,
      once: true,
    }).catch((error: unknown) =>
      console.warn('[terminal] start script failed', taskId, step.key, error instanceof Error ? error.message : error),
    )
  }
}
