import { spawn } from 'node:child_process'
import { readdir, rm } from 'node:fs/promises'
import { availableParallelism, homedir, hostname, totalmem, userInfo } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { checkBox, factsOf } from './checks.js'
import { makeDir, readConfig, VERSION, workerDir, writeConfig, type WorkerConfig } from './config.js'
import { Connection, UNAUTHORIZED } from './connection.js'
import { Deadlines } from './deadlines.js'
import { Docker, dockerCommand, type RunDocker } from './docker.js'
import { askWorker, takeLock } from './lock.js'
import { Runner } from './runner.js'
import { checkSystemd, hasService, installService, removeService, startService, TURNED_AWAY } from './service.js'

/*
 * `lunal-cli worker`: runs your Lunal tasks on a Linux machine you own, each
 * in its own Docker container. It only makes outgoing connections, and Lunal
 * can only ask it for the container jobs in jobs.ts.
 */

/** The machine this runs on, as far as the worker needs it. */
export interface Box {
  home: string
  user: string
  env: Record<string, string | undefined>
  platform: string
  arch: string
  hostname: string
  cpus: number
  memoryBytes: number
  docker: RunDocker
  run(command: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  /** Asks in the terminal. Null when there's none. */
  ask: ((question: string) => Promise<string>) | null
  /** Everything piped in. */
  input(): Promise<string>
  say(text: string): void
}

interface Options {
  service: boolean
  anyImage: boolean
}

const USAGE = `Usage: lunal-cli worker <command>

Runs your Lunal tasks on this Linux machine, each in its own Docker container.

Commands:
  connect --url <url>   Pair this machine and run tasks on it. Asks for the code, or reads it from a pipe
                        (copy the whole command from Settings → Sandboxes)
  start                 Run tasks again on a paired machine
  status                Show what it's paired with and its containers
  remove                Delete the containers and unpair this machine

Options:
  --service     With connect or start: keep it running in the background (systemd)
  --any-image   With connect or start: also run images other than Lunal's own
  --yes         With remove: don't ask first`

const TICK_MS = 30_000
const REQUEST_TIMEOUT_MS = 20_000

const thisBox = (): Box => ({
  home: homedir(),
  user: userInfo().username,
  env: process.env,
  platform: process.platform,
  arch: process.arch,
  hostname: hostname(),
  cpus: availableParallelism(),
  memoryBytes: totalmem(),
  docker: dockerCommand(),
  run: (command, args) =>
    new Promise((resolve) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let [stdout, stderr] = ['', '']
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
      child.on('error', (error) => resolve({ code: 127, stdout, stderr: error.message }))
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    }),
  ask: process.stdin.isTTY
    ? async (question) => {
        const prompt = createInterface({ input: process.stdin, output: process.stderr })
        try {
          return await prompt.question(question)
        } finally {
          prompt.close()
        }
      }
    : null,
  input: async () => {
    let text = ''
    for await (const chunk of process.stdin) text += String(chunk)
    return text
  },
  say: (text) => void process.stderr.write(`${text}\n`),
})

/** Runs `lunal-cli worker …` and gives the exit code. */
export const workerCommand = async (argv: string[], box: Box = thisBox()): Promise<number> => {
  const usageError = (problem: string) => {
    box.say(`${problem}\n\n${USAGE}`)
    return 1
  }
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        url: { type: 'string' },
        service: { type: 'boolean', default: false },
        'any-image': { type: 'boolean', default: false },
        yes: { type: 'boolean', short: 'y', default: false },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    return usageError((error as Error).message)
  }
  const { values, positionals } = parsed
  const [command, ...extra] = positionals
  const options = { service: values.service, anyImage: values['any-image'] }
  if (values.help) {
    box.say(USAGE)
    return 0
  }
  try {
    if (command === 'connect' && extra.length) {
      return usageError('The code isn’t part of the command, where others on this machine could read it: run it without, and it asks.')
    }
    if (extra.length) return usageError(`What’s “${extra[0]}”?`)
    switch (command) {
      case 'connect': {
        const url = coreUrl(values.url)
        if (!url) return usageError('Copy the whole command from Settings → Sandboxes in Lunal: it has a --url.')
        return await connect(box, url, options)
      }
      case 'start':
        return await start(box, options)
      case 'status':
        return await status(box)
      case 'remove':
        return await remove(box, values.yes)
      default:
        return usageError(command ? `There’s no "${command}" command.` : 'Which command?')
    }
  } catch (error) {
    box.say(error instanceof Error ? error.message : String(error))
    return 1
  }
}

/** Core's address, or null for none. Only https: the code, the token and everything in the containers' variables go over it. */
const coreUrl = (text: string | undefined) => {
  if (!text || !URL.canParse(text)) return null
  const { protocol, hostname } = new URL(text)
  if (!/^https?:$/.test(protocol)) return null
  if (protocol === 'http:' && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname)) {
    throw new Error(
      `${text} isn’t encrypted, so others on the network could read this machine’s login. Lunal’s address has to start with https://.`,
    )
  }
  return text.replace(/\/+$/, '')
}

const request = async (url: string, init: RequestInit = {}) => {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    const { cause, message } = error as Error
    throw new Error(`Couldn’t reach Lunal at ${new URL(url).origin}: ${cause instanceof Error ? cause.message : message}`)
  }
  // Not followed: the worker's WebSocket wouldn't be, so it could pair and then never connect.
  const location = response.status >= 300 && response.status < 400 && response.headers.get('location')
  if (location) {
    throw new Error(
      `Lunal at ${new URL(url).origin} sends this on to ${new URL(location, url).origin}. Use that address as --url (SANDBOX_API_URL on the server).`,
    )
  }
  return response
}

/** Whether core still takes this machine's login. Throws when it can't tell. */
const isPaired = async ({ url, token }: WorkerConfig) => {
  const { status } = await request(`${url}/worker/check`, { headers: { authorization: `Bearer ${token}` } })
  if (status === 204) return true
  if (status === 401) return false
  throw new Error(`Lunal at ${new URL(url).origin} didn’t say whether this machine is still paired (HTTP ${status}). Try again.`)
}

/** Trades the code for a login. With `pairedAs`, only for that machine again: core refuses a code for another, and it isn't spent. */
const pair = async (box: Box, url: string, code: string, pairedAs?: string) => {
  const response = await request(`${url}/worker/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, machine: factsOf(box), version: VERSION, machineId: pairedAs }),
  })
  const body = (await response.json().catch(() => null)) as {
    data?: { machineId?: unknown; token?: unknown; name?: unknown }
    error?: { message?: string }
  } | null
  const { machineId, token, name } = body?.data ?? {}
  if (!response.ok || typeof machineId !== 'string' || typeof token !== 'string') {
    throw new Error(body?.error?.message ?? `Lunal didn’t pair this machine (HTTP ${response.status}).`)
  }
  return { machineId, token, name: String(name) }
}

/** Has core forget this machine's login, so a copy of it is worth nothing. */
const revoke = async (config: WorkerConfig | null) => {
  if (!config) return
  const { ok, status } = await request(`${config.url}/worker/token`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${config.token}` },
  })
  if (!ok) throw new Error(`Lunal at ${new URL(config.url).origin} didn’t cancel this machine’s login (HTTP ${status}).`)
}

/** Runs `use` as this machine's only worker. `stop` in it is what ends it from outside. */
const asOnlyWorker = async (box: Box, dir: string, use: (worker: { status(): string; stop(): void }) => Promise<number>) => {
  await makeDir(dir)
  const worker = { status: () => 'starting', stop: () => {} }
  const release = await takeLock(dir, { status: () => worker.status(), stop: () => worker.stop() })
  if (!release) {
    box.say(RUNNING)
    return 1
  }
  try {
    return await use(worker)
  } finally {
    await release()
  }
}

/** The pairing code, asked for or piped in. Never an argument: every user of the machine can read those. */
const readCode = async (box: Box) => (box.ask ? await box.ask('Pairing code: ') : await box.input()).trim()

const RUNNING = 'A worker is already running on this machine. See it with `lunal-cli worker status`.'

const connect = async (box: Box, url: string, options: Options) => {
  await checkBox(box)
  const dir = workerDir(box.home)
  const code = await readCode(box)
  if (!code) {
    box.say('There’s no pairing code. Copy the whole command from Settings → Sandboxes in Lunal.')
    return 1
  }
  // One set up as a service stays one: otherwise it would start again beside this one.
  const service = options.service || hasService(box)
  if (service) await checkSystemd(box)

  const saved = await readConfig(dir)
  const paired =
    saved &&
    (await isPaired(saved).catch((error: Error) => {
      throw new Error(
        `${error.message}\nThis machine is paired with it. To pair it with another Lunal, run \`lunal-cli worker remove\` first.`,
      )
    }))
  if (paired) {
    if (saved.url !== url) {
      box.say(
        `This machine is already paired with ${saved.url}, so the code wasn’t used.\nUnpair it first with \`lunal-cli worker remove\`.`,
      )
      return 1
    }
    // Throws with another Docker than its containers are in: pairing would make core take them for gone.
    await new Docker(box.docker, dir, saved.machineId, saved.dockerId).list()
  }

  // Before its token is replaced: turned away, it would stop the containers.
  const running = await askWorker(dir, 'status')
  if (running === 'starting') {
    box.say(RUNNING)
    return 1
  }
  if (running !== null) await askWorker(dir, 'stop')

  const result = await asOnlyWorker(box, dir, async (worker) => {
    const dockerId = await new Docker(box.docker, dir, '').engineId()
    const { name, ...login } = await pair(box, url, code, paired ? saved.machineId : undefined).catch((error: Error) => {
      if (running === null || hasService(box)) throw error
      throw new Error(`${error.message}\nThe worker that was running has stopped. Run it again with \`lunal-cli worker start\`.`)
    })
    const config = { url, ...login, dockerId }
    await writeConfig(dir, config)
    box.say(`Paired as “${name}”.`)
    if (!service) return work(box, dir, config, worker, options.anyImage)
    // After pairing: the code would lie around for as long as the install takes.
    await installService(box, dir).catch((error: Error) => {
      throw new Error(`${error.message}\nThe machine is paired. Once that’s fixed, run \`lunal-cli worker start --service\`.`)
    })
    return 0
  })
  // Once the lock is free: the service takes it.
  if (service && result === 0) await startService(box, dir, options.anyImage)
  return result
}

const start = async (box: Box, { service, anyImage }: Options) => {
  const dir = workerDir(box.home)
  if (!(await readConfig(dir))) return notPaired(box)
  if (service) await checkSystemd(box)
  const result = await asOnlyWorker(box, dir, async (worker) => {
    // Read once it's the only worker: `connect` may just have replaced the login.
    const config = await readConfig(dir)
    if (!config) return notPaired(box)
    if (!service) return work(box, dir, config, worker, anyImage)
    await installService(box, dir)
    return 0
  })
  if (service && result === 0) await startService(box, dir, anyImage)
  return result
}

const notPaired = (box: Box) => {
  box.say('This machine isn’t paired. Add it from Settings → Sandboxes in Lunal.')
  return TURNED_AWAY
}

/** Runs tasks until stopped (0) or turned away by core (3). */
const work = async (box: Box, dir: string, config: WorkerConfig, worker: { status(): string; stop(): void }, anyImage: boolean) => {
  // Variables of a container that was starting when the last worker was killed.
  for (const name of await readdir(dir)) if (name.startsWith('env-')) await rm(join(dir, name), { force: true })

  const docker = new Docker(box.docker, dir, config.machineId, config.dockerId)
  const runner = new Runner(docker, new Deadlines(join(dir, 'deadlines.json')), Date.now, box.say, anyImage)
  const connection = new Connection({
    url: config.url,
    token: config.token,
    facts: factsOf(box),
    runner,
    listContainers: async () => (await docker.list()).map(({ sandboxId }) => sandboxId),
    log: box.say,
  })
  const stop = () => connection.stop()
  worker.status = () => (connection.connected ? 'connected' : 'connecting')
  worker.stop = stop
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const ticks = setInterval(() => void runner.tick(), TICK_MS)
  try {
    const code = await connection.run()
    if (code === UNAUTHORIZED) {
      // Nobody manages them any more, and they have keys in their variables. Stopped, not removed: their work may not be pushed.
      await docker.stopAll().then(
        (count) => count && box.say('Its containers were stopped. Their files are still here.'),
        (error: Error) => box.say(`Couldn’t stop its containers: ${error.message}`),
      )
    }
    if (code !== null) return TURNED_AWAY
    box.say('Stopped. Containers that were running still are; start the worker again to manage them.')
    return 0
  } finally {
    clearInterval(ticks)
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

const showContainers = (box: Box, containers: { name: string; running: boolean }[]) => {
  for (const { name, running } of containers) box.say(`  ${name}  ${running ? 'running' : 'stopped'}`)
}

const status = async (box: Box) => {
  const dir = workerDir(box.home)
  const config = await readConfig(dir)
  if (!config) {
    box.say('This machine isn’t paired. Add it from Settings → Sandboxes in Lunal.')
    return 1
  }
  const state = await askWorker(dir, 'status')
  box.say(`Paired with ${config.url}`)
  box.say(`Worker: ${state === null ? 'not running (start it with `lunal-cli worker start`)' : state}`)
  const containers = await new Docker(box.docker, dir, config.machineId, config.dockerId).list()
  box.say(containers.length ? 'Containers:' : 'No containers.')
  showContainers(box, containers)
  return 0
}

const remove = async (box: Box, yes: boolean) => {
  const dir = workerDir(box.home)
  const docker = new Docker(box.docker, dir, '')
  const list = () => docker.list({ everyMachine: true })
  const containers = await list()
  if (containers.length) {
    box.say('This deletes these containers, with any work in them that isn’t pushed:')
    showContainers(box, containers)
  } else box.say('There are no Lunal containers on this machine.')
  if (!yes) {
    if (!box.ask) {
      box.say('Nothing was deleted. Run it with --yes to go ahead.')
      return 1
    }
    if (!/^y(es)?$/i.test((await box.ask('Delete them and unpair this machine? (y/N) ')).trim())) {
      box.say('Nothing was deleted.')
      return 1
    }
  }
  await removeService(box)
  await askWorker(dir, 'stop')
  // Again: the worker may have made one since.
  for (const { name } of await list()) await docker.removeAny(name)
  await docker.removeNetwork()
  await revoke(await readConfig(dir)).catch((error: Error) =>
    box.say(`${error.message}\nSo this machine’s login still counts: remove the machine in Lunal’s Settings → Sandboxes.`),
  )
  await rm(dir, { recursive: true, force: true })
  box.say('Done. If the machine is still in Lunal’s Settings → Sandboxes, remove it there too.')
  return 0
}
