import { mergeLimits, withFullName, type AgentLimits, type AgentLogin, type AgentModel } from '@lunal/shared'
import { z } from 'zod'
import { asListed } from '../agents/model-list.js'
import { withNewer } from '../agents/models.js'
import { getAgent } from '../agents/registry.js'
import type { AgentDefinition } from '../agents/types.js'
import { Prisma, type CredentialKind, type ProviderCredential } from '../generated/prisma/client.js'
import { decrypt, encrypt } from '../lib/crypto.js'
import { badRequest, conflict, HttpError, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { toHttpError } from '../sandbox/errors.js'
import { getProvider } from '../sandbox/registry.js'
import { errorReason } from '../lib/error-reason.js'
import { disconnectMachine } from './machine-gateway.js'
import type { MachineStatus } from './machine-service.js'
import { discovering } from './model-discovery-state.js'
import {
  ProviderError,
  withinCap,
  withinLimits,
  type Connector,
  type Credentials,
  type SandboxProvider,
  type SizeCap,
  type SizeLimits,
  type SizeOption,
} from '../sandbox/types.js'

export const MAX_CREDENTIALS_PER_USER = 20
const ACTIVE_STATUSES = ['STARTING', 'RUNNING', 'STOPPED'] as const

export const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002'

/** AAD for the encrypted secret: a row's ciphertext only decrypts for its own user + provider. */
const secretContext = (userId: string, provider: string) => `provider-credential:${userId}:${provider}`

/** The credential fields as stored: encrypted, for this user and provider only. */
export const sealCredentials = (userId: string, provider: string, credentials: Credentials) =>
  encrypt(JSON.stringify(credentials), secretContext(userId, provider))

export const requireProvider = (id: string): SandboxProvider => {
  const provider = getProvider(id)
  if (!provider) throw badRequest('unknown_provider', `Unknown provider "${id}".`)
  return provider
}

export const requireAgent = (id: string): AgentDefinition => {
  const agent = getAgent(id)
  if (!agent) throw badRequest('unknown_agent', `Unknown agent "${id}".`)
  return agent
}

const requireConnector = (kind: CredentialKind, id: string): Connector => (kind === 'AGENT' ? requireAgent(id) : requireProvider(id))

/**
 * The form the fields were filled in: an agent's plan sign-in is its login
 * field alone (no provider to pick, and far longer than a key), otherwise the
 * connector's own fields.
 */
const formOf = (provider: Connector, fields: unknown) => {
  const login = (provider.info as Partial<AgentDefinition['info']>).subscription?.field
  const keys = fields && typeof fields === 'object' ? Object.keys(fields) : []
  return login && keys.length === 1 && keys[0] === login.key ? [login] : provider.info.fields
}

/** Validates submitted fields against the connector's declared form. Unknown keys are rejected. */
/**
 * A secret as the provider expects it, however it was pasted: a key never has
 * whitespace in it, so a line break from a wrapped terminal line, spaces, and
 * invisible characters copied from a web page go; so do quotes around it and
 * an `export NAME=` / `NAME=` in front. Login files (JSON) are left whole.
 */
export const cleanSecret = (value: string) => {
  let trimmed = value.trim()
  if (trimmed.startsWith('{')) return trimmed
  // `claude setup-token` prints "Store this token securely…" right after the token: a paste of
  // both would glue that onto it once the line break goes, so it's cut off first (as lunal-cli does).
  const token = trimmed.indexOf('sk-ant-oat')
  if (token >= 0) {
    const after = trimmed.slice(token).search(/store this token/i)
    // A token is letters, digits, - and _: a closing quote from `NAME="…"` isn't part of it.
    trimmed = trimmed
      .slice(token, after < 0 ? undefined : token + after)
      .trim()
      .replace(/['"`;]+$/, '')
  }
  return (
    trimmed
      // Only names that look like environment variables (ANTHROPIC_API_KEY=), so a key with `=` in it stays whole.
      .replace(/^(?:export\s+)?[A-Z][A-Z0-9]*_[A-Z0-9_]*\s*=\s*(?=\S)/, '')
      .replace(/^(['"`])([\s\S]*)\1$/, '$2')
      .replace(/[\s\u00a0\u200b-\u200d\u2060\ufeff]+/g, '')
  )
}

const parseFields = (provider: Connector, fields: unknown): Credentials => {
  const shape = Object.fromEntries(
    formOf(provider, fields).map((field) => {
      const value = field.options
        ? z.enum(field.options.map((option) => option.value) as [string, ...string[]], {
            error: `Choose a ${field.label.toLowerCase()}.`,
          })
        : z
            .string()
            .trim()
            .max(field.long ? 32_768 : 4096)
      if (field.required) {
        return [field.key, field.options ? value : (value as z.ZodString).min(1, `${field.label} is required.`)]
      }
      return [field.key, value.optional()]
    }),
  )
  const parsed = z.strictObject(shape).parse(fields) as Record<string, string | undefined>
  // Secrets on one line are cleaned up as pasted; multi-line ones (keys in PEM, login files) only trimmed.
  const form = new Map(formOf(provider, fields).map((field) => [field.key, field]))
  for (const [key, value] of Object.entries(parsed)) {
    const field = form.get(key)
    if (value && field?.secret && !field.long) parsed[key] = cleanSecret(value)
  }
  return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => !!entry[1]))
}

/** A machine is paired, not given a key: there's none to enter, show or replace. */
const requireKeyed = (provider: Connector) => {
  if (provider.info.connect === 'pairing') {
    throw badRequest('pairing_required', `${provider.info.name} is connected by pairing it, not with a key.`)
  }
}

const hintFor = (provider: Connector, credentials: Credentials) =>
  provider.hint?.(credentials) ?? (credentials[provider.info.primaryField] ?? '').slice(-4)

/** Checks the credentials against the provider; translates rejections into a clear 422. */
const verifyWithProvider = async (provider: Connector, credentials: Credentials) => {
  try {
    await provider.verify(credentials)
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.kind === 'auth') {
        // With the reason, so it says what to fix.
        const reason = errorReason(error.cause ?? error)
        throw new HttpError(422, 'invalid_credentials', `${provider.info.name} rejected these credentials: ${reason}`)
      }
      throw toHttpError(error, provider.info.name)
    }
    throw error
  }
}

export const toCredentialDto = (credential: ProviderCredential, machine: MachineStatus | null = null) => ({
  id: credential.id,
  kind: credential.kind,
  provider: credential.provider,
  label: credential.label,
  hint: credential.hint,
  status: credential.status,
  lastVerifiedAt: credential.lastVerifiedAt,
  lastError: credential.lastError,
  limits: credential.limits,
  // Full names ("Opus 5.5"), also on lists saved before they were named so.
  models: Array.isArray(credential.models)
    ? asListed(credential.provider, (credential.models as unknown as AgentModel[]).map(withFullName))
    : credential.models,
  commands: credential.commands,
  /**
   * This account's models are being read: from its provider, or by starting its agent in a
   * short-lived sandbox. Set as the read starts, so the listing that started it already says so.
   */
  modelsDiscovering: modelReads.has(credential.id) || discovering.has(credential.id),
  /** Your own machine: what it has, and whether its worker is connected. */
  machine,
  createdAt: credential.createdAt,
})

/** The user's keys, leaving out those for a provider or agent Lunal no longer offers (they're kept, in case it returns). */
export const listCredentials = async (userId: string, kind?: CredentialKind) =>
  (await prisma.providerCredential.findMany({ where: { userId, kind }, orderBy: { createdAt: 'asc' } })).filter((credential) =>
    credential.kind === 'AGENT' ? !!getAgent(credential.provider) : !!getProvider(credential.provider),
  )

/** Loads a credential the user owns; `kind` guards against e.g. launching a sandbox with an agent key. */
export const getCredential = async (userId: string, id: string, kind?: CredentialKind) => {
  const credential = await prisma.providerCredential.findFirst({ where: { id, userId, kind } })
  if (!credential) throw notFoundError('Credential not found.')
  return credential
}

/** Decrypts a stored credential. Only call right before a provider request. */
export const revealCredentials = (credential: ProviderCredential): Credentials =>
  JSON.parse(decrypt(credential.secret, secretContext(credential.userId, credential.provider)))

/** The key's saved fields, for its owner to see. */
export const showCredential = async (userId: string, id: string) => {
  const credential = await getCredential(userId, id)
  const connector = credential.kind === 'SANDBOX' ? getProvider(credential.provider) : undefined
  if (connector) requireKeyed(connector)
  return revealCredentials(credential)
}

const labelTaken = () => conflict('label_taken', 'You already have a credential with that name.')

/** An agent key's usage counts as fresh this long; older, listing the keys reads it again. */
const LIMITS_FRESH_MS = 5 * 60_000
/** Reads in flight, by credential, so one key is read once at a time. */
const limitsReads = new Map<string, Promise<void>>()

/**
 * Reads an agent key's usage limits from its provider (where it has them)
 * and stores them. Never throws: no numbers just means none to show yet.
 */
const refreshLimits = (credential: ProviderCredential) => {
  const agent = credential.kind === 'AGENT' && credential.status === 'VALID' ? getAgent(credential.provider) : undefined
  if (!agent?.limits) return Promise.resolve()
  const running = limitsReads.get(credential.id)
  if (running) return running
  const read = (async () => {
    const limits = await agent.limits!(revealCredentials(credential)).catch(() => null)
    if (!limits) return
    await prisma.providerCredential
      .update({
        where: { id: credential.id },
        data: { limits: mergeLimits(credential.limits as AgentLimits | null, limits) as unknown as Prisma.InputJsonValue },
      })
      .catch(() => {})
  })().finally(() => limitsReads.delete(credential.id))
  limitsReads.set(credential.id, read)
  return read
}

/** Model reads in flight, by credential; and when each key last had one, so a key without models isn't asked on every listing. */
const modelReads = new Map<string, Promise<void>>()
const modelsTriedAt = new Map<string, number>()
const MODELS_RETRY_MS = 60 * 60_000
/** How often a key that has models is checked for ones that came out since. */
const MODELS_FRESH_MS = 24 * 60 * 60_000

const modelsOf = (credential: ProviderCredential) =>
  Array.isArray(credential.models) ? (credential.models as unknown as AgentModel[]) : []

/**
 * Reads the models an agent key can use from its provider, before the agent
 * has run, and stores them. Never throws. Only
 * fills a key the agent hasn't listed its own models on yet, unless `force`
 * (a new key, whose old list was another account's).
 */
const refreshModels = (credential: ProviderCredential, force = false) => {
  const agent = credential.kind === 'AGENT' && credential.status === 'VALID' ? getAgent(credential.provider) : undefined
  if (!agent?.models) return Promise.resolve()
  const running = modelReads.get(credential.id)
  if (running) return running
  modelsTriedAt.set(credential.id, Date.now())
  const read = (async () => {
    const models = await agent.models!(revealCredentials(credential)).catch(() => null)
    if (!models?.length) {
      // Only the agent knows this account's models (a subscription login): ask it, in a short-lived sandbox.
      const { discoverModels } = await import('./model-discovery.js')
      return discoverModels(credential, { force })
    }
    const previous = modelsOf(credential)
    await prisma.providerCredential
      .updateMany({
        // Not over a list the agent reported in the meantime.
        where: {
          id: credential.id,
          ...(!force && { models: previous.length ? { equals: previous as unknown as Prisma.InputJsonValue } : { equals: Prisma.DbNull } }),
        },
        data: { models: models as unknown as Prisma.InputJsonValue },
      })
      .catch(() => {})
  })().finally(() => modelReads.delete(credential.id))
  modelReads.set(credential.id, read)
  return read
}

/**
 * Adds the models a key's provider has brought out since its list was saved.
 * Only asks the provider: a key only its agent can list for (some plan logins)
 * waits for the agent's next run, as asking takes a sandbox. Never throws.
 */
const addNewModels = (credential: ProviderCredential) => {
  const agent = credential.kind === 'AGENT' && credential.status === 'VALID' ? getAgent(credential.provider) : undefined
  if (!agent?.models) return
  modelsTriedAt.set(credential.id, Date.now())
  void (async () => {
    const listed = await agent.models!(revealCredentials(credential))
    if (!listed?.length) return
    const saved = modelsOf(credential)
    const models = await withNewer(saved, listed)
    if (models === saved) return
    await prisma.providerCredential.updateMany({
      // Not over a list the agent reported in the meantime.
      where: { id: credential.id, models: { equals: saved as unknown as Prisma.InputJsonValue } },
      data: { models: models as unknown as Prisma.InputJsonValue },
    })
  })().catch((error: unknown) =>
    console.warn('[models] new ones not read', { credentialId: credential.id, error: error instanceof Error ? error.message : error }),
  )
}

/** Reads models in the background: for agent keys with none listed yet, and once a day the new ones for the rest. */
export const refreshStaleModels = (credentials: ProviderCredential[]) => {
  for (const credential of credentials) {
    const since = Date.now() - (modelsTriedAt.get(credential.id) ?? 0)
    if (!modelsOf(credential).length) {
      if (since >= MODELS_RETRY_MS) void refreshModels(credential)
    } else if (since >= MODELS_FRESH_MS) addNewModels(credential)
  }
}

/** Agent keys whose usage is missing or older than a few minutes: read again in the background. */
export const refreshStaleLimits = (credentials: ProviderCredential[]) => {
  for (const credential of credentials) {
    const at = (credential.limits as AgentLimits | null)?.at ?? 0
    if (Date.now() - at > LIMITS_FRESH_MS) void refreshLimits(credential)
  }
}

export const createCredential = async (
  userId: string,
  input: { kind: CredentialKind; provider: string; label?: string; fields: unknown },
) => {
  const provider = requireConnector(input.kind, input.provider)
  requireKeyed(provider)
  const credentials = parseFields(provider, input.fields)

  const count = await prisma.providerCredential.count({ where: { userId } })
  if (count >= MAX_CREDENTIALS_PER_USER) {
    throw conflict('credential_limit', `You can connect up to ${MAX_CREDENTIALS_PER_USER} credentials.`)
  }

  // Never store a key we haven't seen work.
  await verifyWithProvider(provider, credentials)

  let created: ProviderCredential
  try {
    created = await prisma.providerCredential.create({
      data: {
        userId,
        kind: input.kind,
        provider: provider.info.id,
        label: input.label?.trim() || provider.info.name,
        secret: sealCredentials(userId, provider.info.id, credentials),
        hint: hintFor(provider, credentials),
        status: 'VALID',
        lastVerifiedAt: new Date(),
      },
    })
  } catch (error) {
    if (isUniqueViolation(error)) throw labelTaken()
    throw error
  }
  // A new agent key shows its usage and models at once (a few seconds at most; later otherwise).
  await withinMs(Promise.all([refreshLimits(created), refreshModels(created, true)]), 8_000)
  return prisma.providerCredential.findUniqueOrThrow({ where: { id: created.id } })
}

/** Waits for `work`, but no longer than `ms`: it carries on in the background past that. */
const withinMs = (work: Promise<unknown>, ms: number) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, ms))])

/** Renames and/or replaces the keys. New keys are verified before they're saved. */
export const updateCredential = async (userId: string, id: string, input: { label?: string; fields?: unknown }) => {
  const existing = await getCredential(userId, id)
  const provider = requireConnector(existing.kind, existing.provider)

  let secretUpdate = {}
  if (input.fields !== undefined) {
    requireKeyed(provider)
    const credentials = parseFields(provider, input.fields)
    await verifyWithProvider(provider, credentials)
    secretUpdate = {
      secret: sealCredentials(userId, provider.info.id, credentials),
      hint: hintFor(provider, credentials),
      status: 'VALID' as const,
      lastVerifiedAt: new Date(),
      lastError: null,
      // A new key may be on another plan: what the old one was refused is forgotten.
      sizeCap: Prisma.DbNull,
    }
  }

  let updated: ProviderCredential
  try {
    updated = await prisma.providerCredential.update({
      where: { id: existing.id },
      data: {
        ...(input.label?.trim() && { label: input.label.trim() }),
        ...secretUpdate,
        // A new key's usage and models are its own: the old one's go, and are read for it below.
        ...(input.fields !== undefined && { limits: Prisma.DbNull, models: Prisma.DbNull }),
      },
    })
  } catch (error) {
    if (isUniqueViolation(error)) throw labelTaken()
    throw error
  }
  if (input.fields === undefined) return updated
  await withinMs(Promise.all([refreshLimits(updated), refreshModels(updated, true)]), 8_000)
  return prisma.providerCredential.findUniqueOrThrow({ where: { id: updated.id } })
}

/** Re-checks stored keys (e.g. after the user rotated them at the provider). */
export const reverifyCredential = async (userId: string, id: string) => {
  const credential = await getCredential(userId, id)
  const provider = requireConnector(credential.kind, credential.provider)

  try {
    await provider.verify(revealCredentials(credential))
  } catch (error) {
    if (error instanceof ProviderError && error.kind === 'auth') {
      return prisma.providerCredential.update({
        where: { id },
        data: { status: 'INVALID', lastVerifiedAt: new Date(), lastError: `${provider.info.name} rejected these credentials.` },
      })
    }
    if (error instanceof ProviderError) throw toHttpError(error, provider.info.name)
    throw error
  }

  // Agent keys also bring their account's usage limits up to date, where the provider has them.
  const agent = credential.kind === 'AGENT' ? getAgent(credential.provider) : undefined
  const limits = agent?.limits ? await agent.limits(revealCredentials(credential)).catch(() => null) : null
  // And its models, when the agent hasn't listed them yet.
  if (!modelsOf(credential).length) await withinMs(refreshModels({ ...credential, status: 'VALID' }), 8_000)
  return prisma.providerCredential.update({
    where: { id },
    data: {
      status: 'VALID',
      lastVerifiedAt: new Date(),
      lastError: null,
      ...(limits ? { limits: mergeLimits(credential.limits as AgentLimits | null, limits) as unknown as Prisma.InputJsonValue } : {}),
    },
  })
}

/**
 * What an agent signs in with in the sandbox: its settings and, when its key
 * is a subscription login, that login, in a folder of the key's own.
 */
export const agentSetup = (credential: ProviderCredential): { env: Record<string, string>; login?: AgentLogin } => {
  const { runtime } = requireAgent(credential.provider)
  const credentials = revealCredentials(credential)
  const env = runtime.env(credentials)
  const content = runtime.login?.content(credentials)
  if (!runtime.login || !content) return { env }
  const home = `~/.lunal/logins/${credential.id}`
  const files = Object.entries(runtime.login.files?.(credentials) ?? {}).map(([name, text]) => ({ path: `${home}/${name}`, content: text }))
  return {
    env: { ...env, ...runtime.login.env(home) },
    login: { id: credential.id, path: `${home}/${runtime.login.file}`, content, ...(files.length ? { files } : {}) },
  }
}

/**
 * Keeps the login an agent refreshed in a sandbox in place of the stored one,
 * which the refresh cancelled. Only for the sandbox owner's own key, and only
 * a login for the same account.
 */
export const keepRefreshedLogin = async (userId: string, report: { id: string; content: string }) => {
  if (typeof report?.id !== 'string' || typeof report.content !== 'string' || report.content.length > 32_768) return
  const credential = await prisma.providerCredential.findFirst({ where: { id: report.id, userId, kind: 'AGENT' } })
  const agent = credential && getAgent(credential.provider)
  if (!credential || !agent?.runtime.login) return
  const current = revealCredentials(credential)
  if (current.apiKey === report.content) return
  const updated = agent.runtime.login.update(current, report.content)
  if (!updated) return
  await prisma.providerCredential.update({
    where: { id: credential.id },
    data: { secret: encrypt(JSON.stringify(updated), secretContext(userId, credential.provider)), hint: hintFor(agent, updated) },
  })
}

export const markCredentialInvalid = (id: string, providerName: string) =>
  prisma.providerCredential.update({
    where: { id },
    data: { status: 'INVALID', lastError: `${providerName} rejected these credentials.` },
  })

export const countActiveSandboxes = (credentialId: string) =>
  prisma.sandbox.count({ where: { credentialId, status: { in: [...ACTIVE_STATUSES] } } })

/**
 * Deletes a credential. Live sandboxes would keep billing the user with no way
 * to manage them from here, so deletion is refused unless the caller opts in
 * to destroying them first.
 */
export const deleteCredential = async (
  userId: string,
  id: string,
  destroySandbox: (userId: string, sandboxId: string) => Promise<unknown>,
  options: { destroySandboxes: boolean },
) => {
  const credential = await getCredential(userId, id)
  const machine = await prisma.machine.findUnique({ where: { credentialId: id }, select: { id: true } })
  const active = await prisma.sandbox.findMany({
    where: { credentialId: id, status: { in: [...ACTIVE_STATUSES] } },
    select: { id: true },
  })

  if (active.length > 0) {
    if (!options.destroySandboxes) {
      throw conflict(
        'credential_in_use',
        `${active.length} sandbox${active.length === 1 ? ' is' : 'es are'} still running on this credential.`,
      )
    }
    // Sequential keeps us well inside provider rate limits.
    for (const sandbox of active) await destroySandbox(userId, sandbox.id)
  }

  await prisma.providerCredential.delete({ where: { id: credential.id } })
  // Its worker's token went with it.
  if (machine) disconnectMachine(machine.id, 'machine removed')
}

/** An account's limits change rarely: asked at most this often. */
const LIMITS_TTL_MS = 10 * 60_000
const limitsCache = new Map<string, { at: number; limits: SizeLimits }>()

/** A size the provider turned down is remembered this long: plans get upgraded. */
const SIZE_CAP_TTL_MS = 7 * 24 * 60 * 60_000

/** What the provider last turned down as too big for this key, while it's remembered. */
const sizeCapOf = (credential: ProviderCredential): SizeCap | null => {
  const cap = credential.sizeCap as SizeCap | null
  return cap && Date.now() - Date.parse(cap.at) < SIZE_CAP_TTL_MS ? cap : null
}

/** Words a provider uses when a machine is too big for the account (CPU or memory, over a limit). */
const RESOURCE_WORDS = /\b(v?cpus?|cores?|memory|ram|mem|resources?)\b/i
const LIMIT_WORDS = /(limit|quota|exceed|maximum|\bmax\b|too (large|big|many)|not allowed|insufficient|allowed|plan|tier)/i

/**
 * After a create failed: when the provider turned the size down as too big for
 * the account, remember it, so it and bigger sizes are locked for this key.
 * The smallest size is never locked this way: failing that is something else.
 */
export const noteSizeRejected = async (credentialId: string, size: SizeOption, error: unknown) => {
  if (!(error instanceof ProviderError) || ['auth', 'not_found', 'rate_limited', 'timeout', 'dns', 'offline'].includes(error.kind)) return
  const reason = errorReason(error.cause ?? error)
  if (!RESOURCE_WORDS.test(reason) || !LIMIT_WORDS.test(reason)) return
  const credential = await prisma.providerCredential.findUnique({ where: { id: credentialId } })
  if (!credential) return
  const sizes = requireProvider(credential.provider).info.sizes
  if (size.id === sizes[0]?.id) return
  const current = sizeCapOf(credential)
  // Keep the smallest size turned down.
  if (current && current.cpus <= size.cpus && current.memoryGB <= size.memoryGB) return
  const cap: SizeCap = { cpus: size.cpus, memoryGB: size.memoryGB, reason, at: new Date().toISOString() }
  await prisma.providerCredential.update({ where: { id: credentialId }, data: { sizeCap: cap as unknown as Prisma.InputJsonValue } })
  console.warn(
    `[sandbox:${credential.provider}] ${size.cpus} CPU / ${size.memoryGB} GB is too big for credential ${credentialId}: ${reason}`,
  )
}

/**
 * The sizes a sandbox credential can start: the provider's sizes, with those
 * beyond this account's limits locked, where the provider tells us its limits,
 * and those it already turned down as too big.
 */
export const credentialSizes = async (userId: string, id: string) => {
  const credential = await getCredential(userId, id, 'SANDBOX')
  const provider = requireProvider(credential.provider)
  const { fixedSize } = provider.info
  const sizes = withinCap(provider.info.sizes, sizeCapOf(credential))
  if (!provider.sizeLimits || !sizes.length) return { sizes, fixedSize }

  const key = `${credential.id}:${credential.updatedAt.getTime()}`
  let limits = limitsCache.get(key)?.limits
  if (!limits || Date.now() - limitsCache.get(key)!.at > LIMITS_TTL_MS) {
    // Unknown limits lock nothing: starting the sandbox is the real check.
    limits = await provider.sizeLimits(revealCredentials(credential)).catch(() => ({ maxCpus: null, maxMemoryGB: null }))
    limitsCache.set(key, { at: Date.now(), limits })
  }
  return { sizes: withinLimits(sizes, limits), fixedSize, lockedPlatforms: limits.lockedPlatforms }
}
