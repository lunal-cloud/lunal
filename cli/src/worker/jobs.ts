import type { WorkerErrorCode, WorkerJobs } from '@lunal/shared'

/*
 * What core may ask of this machine, checked field by field. These five jobs
 * are all there is, and each only names a Lunal container: nothing core sends
 * can become a Docker option, a mount or a command on the machine itself.
 */

/** A job that can't be done, with the code core knows it by. */
export class JobError extends Error {
  constructor(
    readonly code: WorkerErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'JobError'
  }
}

export type Job = { [J in keyof WorkerJobs]: { name: J; params: WorkerJobs[J]['params'] } }[keyof WorkerJobs]

type Check = (value: unknown) => boolean
const text =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value)
const positive: Check = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value)

const externalId = text(/^lunal-[A-Za-z0-9_-]{1,64}$/)
/** Can't start with a dash, which Docker would read as an option. */
export const isImage = text(/^[A-Za-z0-9][\w./:@-]{0,255}$/)
const env: Check = (value) =>
  isObject(value) && Object.entries(value).every(([name, item]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && typeof item === 'string')

const JOBS: { [J in keyof WorkerJobs]: Record<keyof WorkerJobs[J]['params'], Check> } = {
  create: {
    sandboxId: text(/^[A-Za-z0-9_-]{1,64}$/),
    image: isImage,
    cpus: positive,
    memoryGB: positive,
    env,
    timeoutMs: positive,
    onIdle: text(/^(stop|remove)$/),
  },
  state: { externalId },
  exec: {
    externalId,
    command: (value) => typeof value === 'string' && value.length > 0,
    cwd: optional(text(/^\//)),
    env: optional(env),
    timeoutMs: positive,
  },
  keepAwake: { externalId, timeoutMs: positive },
  destroy: { externalId },
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The job core sent, or a JobError saying what's wrong with it. */
export const parseJob = (name: unknown, params: unknown): Job => {
  if (typeof name !== 'string' || !Object.hasOwn(JOBS, name)) {
    throw new JobError('invalid_request', `This worker doesn't know the job "${String(name)}". Update lunal-cli.`)
  }
  const checks = JOBS[name as keyof WorkerJobs] as Record<string, Check>
  if (!isObject(params)) throw new JobError('invalid_request', `${name}: no params.`)
  const wrong =
    Object.keys(params).find((key) => !Object.hasOwn(checks, key)) ?? Object.keys(checks).find((key) => !checks[key]!(params[key]))
  if (wrong) throw new JobError('invalid_request', `${name}: "${wrong}" isn't valid.`)
  return { name, params } as Job
}
