import type { Deadlines } from './deadlines.js'
import type { Docker } from './docker.js'
import { JobError, parseJob } from './jobs.js'

/*
 * Runs core's jobs on this machine's containers, one at a time for each, and
 * stops the ones nobody has used for a while. Core moves a container's
 * deadline as it's used (`keepAwake`), so while core is away, and for a few
 * minutes after, deadlines mean nothing and nothing is stopped.
 */

const RECONNECT_GRACE_MS = 5 * 60_000
/** For a running container with no deadline (its file was lost). */
const UNKNOWN_DEADLINE_MS = 60 * 60_000
const REFRESH_IMAGE_MS = 24 * 60 * 60_000

export class Runner {
  private connectedAt: number | null = null
  private image: string | null = null
  private pulledAt = 0
  /** The last thing under way for each container. */
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly pulls = new Map<string, Promise<void>>()
  /** How many times the connection was lost. */
  private drops = 0

  constructor(
    private readonly docker: Docker,
    private readonly deadlines: Deadlines,
    private readonly now: () => number = Date.now,
    private readonly log: (message: string) => void = () => {},
    /** Runs any image core names, not only Lunal's own: the user said so with --any-image. */
    private readonly anyImage = false,
  ) {}

  /** Runs `fn` once everything before it on this container is done. */
  private inTurn<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(name) ?? Promise.resolve()).then(fn)
    const settled = result.then(
      () => {},
      () => {},
    )
    this.queues.set(name, settled)
    void settled.then(() => this.queues.get(name) === settled && this.queues.delete(name))
    return result
  }

  /** Does one job. Rejects with a JobError. */
  async run(name: unknown, params: unknown): Promise<unknown> {
    const job = parseJob(name, params)
    switch (job.name) {
      case 'create': {
        const { timeoutMs, ...spec } = job.params
        const externalId = `lunal-${spec.sandboxId}`
        const { drops } = this
        // Core gave up on it then, and can't know of a container made later.
        const stillWanted = () => {
          if (drops !== this.drops) throw new JobError('unavailable', 'The connection dropped while the container was starting.')
        }
        return this.inTurn(externalId, async () => {
          if (await this.docker.inspect(externalId)) await this.docker.start(externalId)
          else {
            if (!this.anyImage && spec.image !== this.image) {
              throw new JobError(
                'invalid_request',
                `This machine only runs Lunal’s own sandbox image, not ${spec.image}. To allow others, start its worker with --any-image.`,
              )
            }
            await this.ensureImage(spec.image)
            stillWanted()
            await this.docker.create(spec)
            try {
              stillWanted()
            } catch (error) {
              await this.docker.remove(externalId)
              throw error
            }
          }
          this.deadlines.set(externalId, this.now() + timeoutMs)
          return { externalId }
        })
      }
      case 'state':
        return { state: await this.docker.state(job.params.externalId) }
      case 'exec':
        // Only starting it takes a turn: a long command mustn't hold up the rest.
        await this.inTurn(job.params.externalId, () => this.docker.start(job.params.externalId))
        return this.docker.exec(job.params)
      case 'keepAwake': {
        const { externalId, timeoutMs } = job.params
        return this.inTurn(externalId, async () => {
          await this.docker.start(externalId)
          this.deadlines.set(externalId, this.now() + timeoutMs)
          return {}
        })
      }
      case 'destroy':
        return this.inTurn(job.params.externalId, () => this.remove(job.params.externalId))
    }
  }

  private async remove(name: string) {
    await this.docker.remove(name)
    this.deadlines.delete(name)
    return {}
  }

  /** Core is there: what it said in `welcome`. */
  async connected(image: string, remove: string[], deadlines: Record<string, number>) {
    this.connectedAt = this.now()
    this.image = image
    for (const [name, ms] of Object.entries(deadlines)) this.deadlines.set(name, this.now() + ms)
    this.refreshImage()
    await Promise.all(
      remove.map((sandboxId) =>
        this.inTurn(`lunal-${sandboxId}`, () => this.remove(`lunal-${sandboxId}`)).catch((error: unknown) =>
          this.log(`Couldn't remove lunal-${sandboxId}: ${messageOf(error)}`),
        ),
      ),
    )
    for (const { name, running } of await this.docker.list()) {
      if (running && this.deadlines.get(name) === undefined) this.deadlines.set(name, this.now() + UNKNOWN_DEADLINE_MS)
    }
  }

  disconnected() {
    this.drops++
    this.connectedAt = null
  }

  /** Stops (or removes) containers past their deadline, and keeps the image fresh. Called now and then. */
  async tick() {
    if (this.connectedAt === null) return
    if (this.now() - this.pulledAt > REFRESH_IMAGE_MS) this.refreshImage()
    if (this.now() - this.connectedAt < RECONNECT_GRACE_MS) return
    await Promise.all(
      this.deadlines
        .due(this.now())
        .map((name) =>
          this.inTurn(name, () => this.retire(name)).catch((error: unknown) => this.log(`Couldn't stop ${name}: ${messageOf(error)}`)),
        ),
    )
  }

  private async retire(name: string) {
    // Used, or core gone, while this waited its turn.
    if ((this.deadlines.get(name) ?? Infinity) > this.now() || this.connectedAt === null) return
    const found = await this.docker.inspect(name)
    if (found?.onIdle === 'remove') await this.docker.remove(name)
    else if (found?.status === 'running') await this.docker.stop(name)
    this.deadlines.delete(name)
    if (found) this.log(`${found.onIdle === 'remove' ? 'Removed' : 'Stopped'} ${name}: idle.`)
  }

  /** The image is here, downloading it if need be. A download under way is waited for, as it's the newer one. */
  private async ensureImage(image: string) {
    await this.pulls.get(image)
    if (await this.docker.imageId(image)) return
    await this.pull(image)
    if (!(await this.docker.imageId(image))) throw new JobError('unavailable', `Couldn't download ${image}: ${this.pullError}`)
  }

  private pullError = ''

  private refreshImage() {
    if (!this.image) return
    this.pulledAt = this.now()
    void this.pull(this.image)
  }

  /** Downloads the image's newest version. Never throws: the one already here still works. */
  private pull(image: string) {
    const running = this.pulls.get(image)
    if (running) return running
    const job = (async () => {
      try {
        const before = await this.docker.imageId(image)
        this.log(
          before ? 'Checking for a newer sandbox image…' : `Downloading the sandbox image (${image}). The first time takes a few minutes…`,
        )
        await this.docker.pull(image)
        const after = await this.docker.imageId(image)
        if (before && after && before !== after) await this.docker.removeImage(before)
        this.log('The sandbox image is ready.')
      } catch (error) {
        this.pullError = messageOf(error)
        this.log(`Couldn't download the sandbox image: ${this.pullError}`)
      }
    })().finally(() => this.pulls.delete(image))
    this.pulls.set(image, job)
    return job
  }

  /** Resolves once no download is under way. */
  async idle() {
    await Promise.all(this.pulls.values())
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
