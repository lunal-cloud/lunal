import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkerJobs } from '@lunal/shared'
import { JobError } from './jobs.js'

/*
 * Docker, through its command line: that follows the user's own Docker setup
 * (contexts, rootless). Every container is labelled with the machine it was
 * made for, and only those are ever touched.
 */

interface DockerResult {
  code: number
  stdout: string
  stderr: string
}
export type RunDocker = (args: string[], options?: { timeoutMs?: number }) => Promise<DockerResult>

/** Most kept of stdout and of stderr, each. */
const MAX_OUTPUT_BYTES = 1024 * 1024
const COMMAND_TIMEOUT_MS = 60_000
/** Room past a command's own limit, which `timeout` in the container keeps. */
const EXEC_MARGIN_MS = 10_000
const PULL_TIMEOUT_MS = 60 * 60_000
/** What `timeout` exits with when it ended the command. */
const TIMED_OUT = 124

const collect = () => {
  const chunks: Buffer[] = []
  let size = 0
  return {
    add: (chunk: Buffer) => {
      if (size < MAX_OUTPUT_BYTES) chunks.push(chunk.subarray(0, MAX_OUTPUT_BYTES - size))
      size += chunk.length
    },
    text: () =>
      Buffer.concat(chunks).toString('utf8') + (size > MAX_OUTPUT_BYTES ? `\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]` : ''),
  }
}

/** Runs the docker command. Rejects when it can't be run at all, or runs past its time. */
export const dockerCommand =
  (bin = 'docker'): RunDocker =>
  (args, { timeoutMs = COMMAND_TIMEOUT_MS } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      const [stdout, stderr] = [collect(), collect()]
      child.stdout.on('data', stdout.add)
      child.stderr.on('data', stderr.add)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, timeoutMs)
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(new JobError('unavailable', `Couldn't run Docker: ${error.message}`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (timedOut) return reject(new JobError('timeout', `docker ${args[0]} took too long.`))
        resolve({ code: code ?? 1, stdout: stdout.text(), stderr: stderr.text() })
      })
    })

/**
 * Variables reach a container through a private file, never through docker's
 * own environment: that process has root-level access here, and libraries
 * and credential helpers it loads read variables no list could name. A file
 * has one variable a line, so a value that doesn't fit goes in as base64
 * under this prefix. DECODE turns those back, ahead of every command.
 */
const ENCODED = 'LUNAL_ENV64_'
/** Docker reads no longer line than 64 KB. */
const MAX_LINE_BYTES = 64 * 1024 - 1
/** `printf x` keeps line breaks at the end of a value, and `command -p` finds base64 whatever PATH was just set. */
const DECODE =
  'for __k in "${!LUNAL_ENV64_@}"; do ' +
  '__v=$(printf %s "${!__k}" | command -p base64 -d; printf x); ' +
  'export "${__k#LUNAL_ENV64_}=${__v%x}"; unset "$__k"; ' +
  'done; unset __k __v\n'

const envLine = (name: string, value: string, encode: boolean) => {
  const line = encode ? `${ENCODED}${name}=${Buffer.from(value).toString('base64')}` : `${name}=${value}`
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
    throw new JobError('invalid_request', `The variable ${name} is too long for your own machine.`)
  }
  return `${line}\n`
}

/**
 * The containers' own network: they reach out, but not each other. Not
 * Docker's default one, where the user's other containers are.
 */
const NETWORK = 'lunal-worker'
const NO_ICC = 'com.docker.network.bridge.enable_icc'
/** Room for big builds and a browser, not for a fork bomb. */
const PIDS_LIMIT = 4096

interface Inspected {
  status: string
  onIdle: 'stop' | 'remove'
}

export class Docker {
  constructor(
    private readonly run: RunDocker,
    /** A folder only this user can read, for the containers' variables. */
    private readonly dir: string,
    private readonly machineId: string,
    /** The Docker this machine was paired with (`engineId`). Empty: not checked. */
    private readonly engine = '',
  ) {}

  /** Tells one Docker's data from another's, or '' if it doesn't say. */
  async engineId() {
    const { code, stdout } = await this.run(['info', '--format', '{{.ID}}'])
    return code === 0 ? stdout.trim() : ''
  }

  /**
   * Another Docker (a different DOCKER_HOST, a data disk that isn't mounted)
   * doesn't have our containers, which isn't the same as them being gone:
   * core would delete their work once they're back.
   */
  private async checkEngine() {
    if (!this.engine) return
    const id = (await this.must(['info', '--format', '{{.ID}}'])).trim()
    if (id === this.engine) return
    throw new JobError(
      'unavailable',
      'This isn’t the Docker this machine was paired with, so its containers may be elsewhere. Start the worker with the same Docker (DOCKER_HOST or context). If you reinstalled Docker, run `lunal-cli worker remove`, then use Pair again in Lunal.',
    )
  }

  /** Runs a command that should work, and gives what it printed. */
  private async must(args: string[], options?: Parameters<RunDocker>[1]) {
    const { code, stdout, stderr } = await this.run(args, options)
    if (code !== 0) throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500) || `${args[0]} failed (exit ${code})`}`)
    return stdout
  }

  /** Runs `use` with the flags that hand over `lines` of variables, in a file only this user can read, gone afterwards. */
  private async withEnv(lines: string[], use: (flags: string[]) => Promise<DockerResult>) {
    if (!lines.length) return use([])
    const file = join(this.dir, `env-${randomUUID()}`)
    try {
      await writeFile(file, lines.join(''), { mode: 0o600, flag: 'wx' })
      return await use(['--env-file', file])
    } finally {
      await rm(file, { force: true })
    }
  }

  /** Makes the containers' network unless it's there. */
  private async ensureNetwork() {
    const isolated = async () => {
      const { code, stdout } = await this.run(['network', 'inspect', '--format', `{{index .Options "${NO_ICC}"}}`, NETWORK])
      if (code !== 0) return null
      return stdout.trim() === 'false'
    }
    let found = await isolated()
    if (found === null) {
      const { code, stderr } = await this.run([
        ...['network', 'create', '--driver', 'bridge', '--opt', `${NO_ICC}=false`],
        ...['--label', 'lunal.worker=1', NETWORK],
      ])
      // Another create may have made it meanwhile.
      found = code === 0 || (await isolated())
      if (found === null) throw new JobError('unavailable', `Docker couldn't make a network: ${stderr.trim().slice(-500)}`)
    }
    if (!found) {
      throw new JobError('unavailable', `The Docker network ${NETWORK} isn’t the one Lunal makes. Remove it: docker network rm ${NETWORK}`)
    }
  }

  /** Removes the containers' network. Docker refuses while one is still on it. */
  async removeNetwork() {
    await this.run(['network', 'rm', NETWORK])
  }

  /** This machine's container of that name, or null. Docker failing is an error, never null. */
  async inspect(name: string): Promise<Inspected | null> {
    const format = '{{.State.Status}}\t{{index .Config.Labels "lunal.machine"}}\t{{index .Config.Labels "lunal.on-idle"}}'
    const { code, stdout, stderr } = await this.run(['container', 'inspect', '--format', format, name])
    if (code !== 0) {
      if (/no such container/i.test(stderr)) {
        await this.checkEngine()
        return null
      }
      throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500)}`)
    }
    const [status = '', machineId, onIdle] = stdout.trim().split('\t')
    return machineId === this.machineId ? { status, onIdle: onIdle === 'remove' ? 'remove' : 'stop' } : null
  }

  private async mustInspect(name: string) {
    const found = await this.inspect(name)
    if (!found) throw new JobError('not_found', `There's no container ${name} on this machine.`)
    return found
  }

  async state(name: string): Promise<WorkerJobs['state']['result']['state']> {
    const found = await this.inspect(name)
    if (!found || found.status === 'removing') return 'TERMINATED'
    return found.status === 'running' ? 'RUNNING' : 'STOPPED'
  }

  async create(spec: Omit<WorkerJobs['create']['params'], 'timeoutMs'>) {
    const name = `lunal-${spec.sandboxId}`
    const labels = {
      'lunal.worker': '1',
      'lunal.machine': this.machineId,
      'lunal.sandbox': spec.sandboxId,
      'lunal.on-idle': spec.onIdle,
    }
    // Encoded only where it has to be: programs started by the image itself see the rest as they are.
    const lines = Object.entries(spec.env).map(([key, value]) => envLine(key, value, /[\r\n]/.test(value)))
    await this.ensureNetwork()
    const { code, stderr } = await this.withEnv(lines, (flags) =>
      this.run([
        ...['run', '-d', '--init', '--pull', 'never', '--name', name],
        ...Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
        // The same limit with swap: no swap on top.
        ...['--cpus', String(spec.cpus), '--memory', `${spec.memoryGB}g`, '--memory-swap', `${spec.memoryGB}g`],
        // Not no-new-privileges: agents and the desktop install packages with sudo, which it breaks.
        ...['--pids-limit', String(PIDS_LIMIT), '--cap-drop', 'NET_RAW', '--network', NETWORK],
        ...flags,
        // Does nothing but stay up: core starts the daemon in it.
        ...['--entrypoint', 'sleep', spec.image, 'infinity'],
      ]),
    )
    if (code === 0) return name
    // Docker may have made it before failing to start it.
    await this.remove(name).catch(() => {})
    throw new JobError('unavailable', `Docker couldn't start the container: ${stderr.trim().slice(-500)}`)
  }

  /** Starts it unless it's running. */
  async start(name: string) {
    const { status } = await this.mustInspect(name)
    if (status !== 'running') await this.must([status === 'paused' ? 'unpause' : 'start', name])
  }

  async stop(name: string) {
    await this.must(['stop', name])
  }

  /** Removes it with its disk. Fine if it's already gone. */
  async remove(name: string) {
    if (await this.inspect(name)) await this.removeAny(name)
  }

  /** Removes a container whatever machine it was made for. Only for names from `list`. */
  async removeAny(name: string) {
    const { code, stderr } = await this.run(['rm', '-f', '-v', name])
    if (code !== 0 && !/no such container/i.test(stderr)) throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500)}`)
  }

  async exec(input: WorkerJobs['exec']['params']): Promise<WorkerJobs['exec']['result']> {
    await this.mustInspect(input.externalId)
    const seconds = Math.max(1, Math.ceil(input.timeoutMs / 1000))
    const started = Date.now()
    // All encoded, so one always wins over the container's own of that name, encoded or not.
    const lines = Object.entries(input.env ?? {}).map(([key, value]) => envLine(key, value, true))
    const { code, stdout, stderr } = await this.withEnv(lines, (flags) =>
      this.run(
        [
          ...['exec', ...(input.cwd ? ['-w', input.cwd] : []), ...flags, input.externalId],
          ...['timeout', '-k', '5', String(seconds), 'bash', '-lc', DECODE + input.command],
        ],
        { timeoutMs: seconds * 1000 + EXEC_MARGIN_MS },
      ),
    )
    if (code === TIMED_OUT && Date.now() - started >= seconds * 1000) throw new JobError('timeout', 'The command took too long.')
    if (code !== 0 && /^(Error response from daemon|Cannot connect to the Docker daemon)/.test(stderr)) {
      throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500)}`)
    }
    return { exitCode: code, stdout, stderr }
  }

  /** Lunal's containers on this computer: this machine's, or with `everyMachine` any an earlier pairing left too. */
  async list({ everyMachine = false } = {}) {
    await this.checkEngine()
    const filters = ['--filter', 'label=lunal.worker=1', ...(everyMachine ? [] : ['--filter', `label=lunal.machine=${this.machineId}`])]
    const out = await this.must(['ps', '-a', ...filters, '--format', '{{.Label "lunal.sandbox"}}\t{{.Names}}\t{{.State}}'])
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sandboxId = '', name = '', state] = line.split('\t')
        return { sandboxId, name, running: state === 'running' }
      })
  }

  /** Stops this machine's running containers, keeping their files. */
  async stopAll() {
    const running = (await this.list()).filter((container) => container.running)
    const results = await Promise.allSettled(running.map(({ name }) => this.stop(name)))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
    return running.length
  }

  /** The id of the image as it is here, or null. */
  async imageId(image: string) {
    const { code, stdout } = await this.run(['image', 'inspect', '--format', '{{.Id}}', image])
    return code === 0 ? stdout.trim() : null
  }

  async pull(image: string) {
    await this.must(['pull', '--quiet', image], { timeoutMs: PULL_TIMEOUT_MS })
  }

  /** Docker refuses while a container still uses it, which is as it should be. */
  async removeImage(id: string) {
    await this.run(['image', 'rm', id])
  }
}
