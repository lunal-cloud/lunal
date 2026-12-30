import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { Environment, Sandbox } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { callSandbox } from './daemon-service.js'
import {
  environmentRepoScripts,
  environmentVars,
  repoEnvironmentVars,
  repoSetupScripts,
  splitRepoFolderKey,
} from './environment-service.js'
import { quote, sandboxRepos, tail } from './repo-service.js'
import { markSetup, setupOf } from './sandbox-setup.js'

/*
 * An environment's setup and update scripts, run in a task's sandbox once its
 * repos (and their .env files) are there: setup, then update. A marker in the
 * sandbox, named for the scripts, says they succeeded: a sandbox used again
 * skips them, a changed script runs them again (a changed variable doesn't: a
 * small edit shouldn't cost a full install), and a failed run tries again with the next message.
 *
 * As others do it: non-interactive (CI=1, no stdin), with the environment's
 * variables, in the repo (or the folder holding several); a failure stops the
 * task with the command's exit code and the end of its output; a script that
 * never ends (a dev server) is stopped with a word on why.
 *
 * Setup has a marker of its own too, for a machine that has it already (one
 * saved for the environment, or whose update script alone changed) and only
 * needs the update. It holds the commits setup ran at: without an update
 * script to catch up with, newer ones run setup again.
 *
 * An environment can have its agent start meanwhile. Then nothing waits here:
 * how it goes is kept in files beside the markers, and the agent is told of a
 * script there that waits for the end, and says when it failed.
 */

const SETUP_TIMEOUT_MS = 20 * 60_000
const UPDATE_TIMEOUT_MS = 5 * 60_000
const MARKERS = '$HOME/.lunal/setup'

/** The scripts as they are: a change runs them again in a sandbox that already ran them. */
const scriptsHash = (environment: Environment, withVars = false) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        setup: environment.setupScript,
        update: environment.updateScript,
        repoScripts: repoSetupScripts(environment),
        ...(withVars && { vars: environmentVars(environment), repoVars: repoEnvironmentVars(environment) }),
      }),
    )
    .digest('hex')
    .slice(0, 16)

/** The setup scripts alone. */
const setupOnlyHash = (environment: Environment) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        environment.setupScript,
        Object.entries(repoSetupScripts(environment)).flatMap(([key, { setup }]) => (setup.trim() ? [[key, setup]] : [])),
      ]),
    )
    .digest('hex')
    .slice(0, 16)

/** One script to run: what it's called in messages, where, and how long it may take. */
interface Step {
  which: 'setup' | 'update'
  /** "setup script", "furlo's setup script"… */
  name: string
  file: string
  script: string
  cwd: string
  timeoutMs: number
}

const runStep = async (userId: string, sandbox: Sandbox, environment: Environment, step: Step) => {
  const command = [
    'set -e',
    `mkdir -p "${MARKERS}"`,
    `file="${MARKERS}/${step.file}.sh"`,
    // The script comes in the command's environment, not its text.
    'printf %s "$LUNAL_SCRIPT" | base64 -d > "$file"',
    `cd ${quote(step.cwd)}`,
    `echo $$ > "${MARKERS}/pid"`,
    // Its output comes back to us, and stays in the sandbox for the agent to read as it goes.
    `exec bash -e "$file" > >(tee -a "${MARKERS}/output.log") 2>&1 </dev/null`,
  ].join('\n')
  const result = await callSandbox(
    userId,
    sandbox.id,
    'exec',
    {
      command,
      env: {
        ...environmentVars(environment),
        // Package managers and installers don't stop to ask.
        CI: '1',
        DEBIAN_FRONTEND: 'noninteractive',
        LUNAL_SCRIPT: Buffer.from(step.script).toString('base64'),
      },
      timeoutMs: step.timeoutMs,
    },
    { timeoutMs: step.timeoutMs + 15_000 },
  )
  const output = tail(`${result.stdout}${result.stderr}`.trim(), 1500)
  if (result.timedOut) {
    throw new HttpError(
      422,
      'script_timeout',
      `The ${step.name} didn't finish in ${step.timeoutMs / 60_000} minutes. Scripts must end: start servers (pnpm dev) from the task, not here.${output ? `\n\n${output}` : ''}`,
    )
  }
  if (result.exitCode !== 0) {
    throw new HttpError(
      422,
      'script_failed',
      `The ${step.name} failed (exit ${result.exitCode}). Fix it in the environment, then send a message to try again.${output ? `\n\n${output}` : ''}`,
    )
  }
}

/**
 * The scripts in the order they run: the environment's setup (in the repo, or
 * the folder holding several), then each repo's own setup in its folder; then
 * the same for update. Empty ones are left out.
 */
const stepsFor = (sandbox: Sandbox, environment: Environment): Step[] => {
  const repos = sandboxRepos(sandbox)
  const own = environmentRepoScripts(environment)
  const workspace = sandbox.repoPath ?? '/home/user'
  const steps: Step[] = []
  for (const which of ['setup', 'update'] as const) {
    const timeoutMs = which === 'setup' ? SETUP_TIMEOUT_MS : UPDATE_TIMEOUT_MS
    const shared = which === 'setup' ? environment.setupScript : environment.updateScript
    if (shared.trim()) steps.push({ which, name: `${which} script`, file: which, script: shared, cwd: workspace, timeoutMs })
    for (const [i, repo] of repos.entries()) {
      // Its root (./) first, then its folders A to Z.
      const places = Object.keys(own)
        .map((key) => ({ key, split: splitRepoFolderKey(key) }))
        .filter(({ split }) => split?.repo.toLowerCase() === repo.fullName.toLowerCase())
        .sort((a, b) => a.split!.folder.localeCompare(b.split!.folder))
      for (const [j, { key, split }] of places.entries()) {
        const script = own[key]?.[which] ?? ''
        if (!script.trim()) continue
        const short = repo.fullName.split('/')[1]
        const where = split!.folder ? `${short}/${split!.folder}` : short
        steps.push({
          which,
          name: `${where}'s ${which} script`,
          file: `${which}-${i}-${j}`,
          script,
          cwd: split!.folder ? posix.join(repo.path, split!.folder) : repo.path,
          timeoutMs,
        })
      }
    }
  }
  return steps
}

/** Sandboxes whose scripts ran as they are now (sandboxId → hash): checked once, not on every message. */
const doneIn = new Map<string, string>()

/** Whether they're noted as run. Sandboxes from before variables were left out have them in their hash. */
const scriptsRan = (sandbox: Sandbox, environment: Environment) => {
  const hash = scriptsHash(environment)
  const noted = setupOf(sandbox).scripts
  if (doneIn.get(sandbox.id) === hash || noted === hash) return true
  if (!noted || noted !== scriptsHash(environment, true)) return false
  // Noted the new way, so the next variable change doesn't run them.
  doneIn.set(sandbox.id, hash)
  void markSetup(sandbox.id, { scripts: hash })
  return true
}

/** Whether the environment's setup scripts are known to have run in the sandbox as they are now (or it has none). */
export const environmentScriptsDone = (sandbox: Sandbox, environment: Environment | null) => {
  if (!environment || !stepsFor(sandbox, environment).length) return true
  return scriptsRan(sandbox, environment)
}

/** After its repos got newer code: the scripts count as not run (setup too, where there's no update script to catch up with). */
export const forgetScripts = async (userId: string, sandboxId: string) => {
  await callSandbox(userId, sandboxId, 'exec', { command: `rm -f "${MARKERS}"/done-*`, timeoutMs: 15_000 })
  doneIn.delete(sandboxId)
  await markSetup(sandboxId, { scripts: '' })
}

/** Scripts under way, by sandbox: one run at a time, which others wait for. */
const underWay = new Map<string, Promise<void>>()

/** Whether the sandbox's scripts are running right now, for an agent that starts meanwhile. */
export const scriptsUnderWay = (sandboxId: string) => underWay.has(sandboxId)

/** Ends when the sandbox's scripts have, however that went. */
export const scriptsSettled = async (sandboxId: string) => {
  await underWay.get(sandboxId)?.catch(() => {})
}

type SetPhase = (phase: string) => Promise<unknown>

/** Prints the commit each repo is at. */
const commits = (sandbox: Sandbox) =>
  ['{ true', ...sandboxRepos(sandbox).map((repo) => `git -C ${quote(repo.path)} rev-parse HEAD 2>/dev/null`), '}'].join('; ')

/** The marker setup leaves, holding the commits it ran at. */
const setupMarker = (environment: Environment) => `${MARKERS}/setup-${setupOnlyHash(environment)}`

const runSetupSteps = async (userId: string, sandbox: Sandbox, environment: Environment, steps: Step[], setPhase: SetPhase) => {
  for (const step of steps.filter(({ which }) => which === 'setup')) {
    await setPhase(`Running the ${step.name}`)
    await runStep(userId, sandbox, environment, step)
  }
  const command = `mkdir -p "${MARKERS}" && ${commits(sandbox)} > "${setupMarker(environment)}"`
  await callSandbox(userId, sandbox.id, 'exec', { command, timeoutMs: 15_000 })
}

/** Runs the setup scripts and nothing else, for a machine that's saved with them done (environment-snapshots.ts). */
export const runSetupScripts = async (userId: string, sandbox: Sandbox, environment: Environment) => {
  await runSetupSteps(userId, sandbox, environment, stepsFor(sandbox, environment), async () => {})
  await callSandbox(userId, sandbox.id, 'exec', { command: `rm -f "${MARKERS}/output.log" "${MARKERS}/pid"`, timeoutMs: 15_000 })
}

/** Runs what hasn't run here yet, setup then update, and leaves a marker for each. */
const runSteps = async (userId: string, sandbox: Sandbox, environment: Environment, steps: Step[], setPhase: SetPhase) => {
  const exec = (command: string) => callSandbox(userId, sandbox.id, 'exec', { command, timeoutMs: 15_000 })
  const hash = scriptsHash(environment)
  const all = `${MARKERS}/done-${hash}`
  const setup = setupMarker(environment)
  const updates = steps.filter(({ which }) => which === 'update')
  const current = updates.length ? 'true' : `[ "$(${commits(sandbox)})" = "$(cat "${setup}")" ]`

  const { stdout } = await exec(
    `if [ -f "${all}" ]; then echo lunal:all; else rm -f "${MARKERS}/output.log"; fi; if [ -f "${setup}" ] && ${current}; then echo lunal:setup; fi`,
  )
  if (!stdout.includes('lunal:all')) {
    if (!stdout.includes('lunal:setup')) await runSetupSteps(userId, sandbox, environment, steps, setPhase)
    for (const step of updates) {
      await setPhase(`Running the ${step.name}`)
      await runStep(userId, sandbox, environment, step)
    }
    await exec(`mkdir -p "${MARKERS}" && touch "${all}"`)
  }
  doneIn.set(sandbox.id, hash)
  await markSetup(sandbox.id, { scripts: hash })
}

const track = (sandboxId: string, job: Promise<void>) => {
  underWay.set(sandboxId, job)
  const forget = () => {
    if (underWay.get(sandboxId) === job) underWay.delete(sandboxId)
  }
  job.then(forget, forget)
  return job
}

/** Runs the environment's scripts in the sandbox, unless they've already run there as they are now. */
export const runEnvironmentScripts = async (userId: string, sandbox: Sandbox, environment: Environment | null, setPhase: SetPhase) => {
  if (!environment || environmentScriptsDone(sandbox, environment)) return
  if (scriptsUnderWay(sandbox.id)) {
    await setPhase('Running the setup script')
    await scriptsSettled(sandbox.id)
    // They may have failed, or have been older ones.
    if (environmentScriptsDone(sandbox, environment)) return
  }
  await track(sandbox.id, runSteps(userId, sandbox, environment, stepsFor(sandbox, environment), setPhase))
}

/** How long the agent's wait lasts before it's told to ask again: under the time agents give a command. */
const WAIT_SECONDS = 90

/**
 * What the agent runs to wait for the scripts: says when they're done, or how
 * they failed. Scripts whose process is gone without either (this server
 * stopped with them half way) are given a while to go on, then up.
 */
export const waitScript = (seconds = WAIT_SECONDS, giveUpAfter = 30) =>
  [
    '#!/bin/sh',
    "# Lunal: waits for this environment's setup, for a while at a time.",
    `D="${MARKERS}"`,
    'waited=0; gone=0',
    `while [ "$waited" -lt ${seconds} ]; do`,
    '  case "$(cat "$D/status" 2>/dev/null)" in',
    '    done) echo "Setup is done."; exit 0 ;;',
    '    failed) echo "Setup failed. The end of its output ($D/output.log):"; tail -c 3000 "$D/output.log" 2>/dev/null; exit 1 ;;',
    '  esac',
    '  if kill -0 "$(cat "$D/pid" 2>/dev/null)" 2>/dev/null; then gone=0; else gone=$((gone + 1)); fi',
    `  if [ "$gone" -ge ${giveUpAfter} ]; then echo "Setup stopped before it was done. Its output is in $D/output.log."; exit 1; fi`,
    '  sleep 1; waited=$((waited + 1))',
    'done',
    'echo "Setup is still running. Run this again to keep waiting. The latest of its output:"',
    'tail -n 5 "$D/output.log" 2>/dev/null',
    'exit 2',
  ].join('\n')

/** Told to an agent that starts while the scripts run. */
export const SETUP_NOTE = `(From Lunal, not the user: this sandbox's setup script is still running, so dependencies may not be installed yet. Start with what doesn't need them: read the code and plan. Before you install, build, test or run anything, run \`sh ~/.lunal/setup/wait.sh\`. It waits for setup to finish, up to ${WAIT_SECONDS} seconds at a time, and shows the output if it failed.)`

/**
 * Starts the environment's scripts without waiting for them. Never fails for
 * what they do: the agent hears of it, and the next message tries again.
 */
export const startEnvironmentScripts = async (userId: string, sandbox: Sandbox, environment: Environment | null) => {
  if (!environment || environmentScriptsDone(sandbox, environment) || scriptsUnderWay(sandbox.id)) return
  const exec = (command: string, env?: Record<string, string>) =>
    callSandbox(userId, sandbox.id, 'exec', { command, env, timeoutMs: 15_000 })
  // Before the agent can ask.
  await exec(
    `mkdir -p "${MARKERS}" && rm -f "${MARKERS}/pid" && echo running > "${MARKERS}/status" && printf %s "$LUNAL_WAIT" | base64 -d > "${MARKERS}/wait.sh"`,
    { LUNAL_WAIT: Buffer.from(waitScript()).toString('base64') },
  )
  const job = async () => {
    let status = 'done'
    try {
      await runSteps(userId, sandbox, environment, stepsFor(sandbox, environment), async () => {})
    } catch (error) {
      status = 'failed'
      console.warn('[scripts] failed beside the agent', sandbox.id, error instanceof HttpError ? error.code : error)
    }
    await exec(`echo ${status} > "${MARKERS}/status"`)
  }
  track(sandbox.id, job()).catch((error: unknown) =>
    console.warn('[scripts] status not written', sandbox.id, error instanceof Error ? error.message : error),
  )
}
