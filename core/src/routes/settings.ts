import { randomUUID } from 'node:crypto'
import express, { Router } from 'express'
import { z } from 'zod'
import { Prisma, type User } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { deleteObject, getObject, putObject, r2Enabled } from '../lib/r2.js'
import { requireAuth } from '../middleware/auth.js'
import { getCredential } from '../services/credential-service.js'
import { MACHINE_SIZES } from '../sandbox/types.js'
import { BRANCH_PATTERN } from '../services/github-service.js'
import { registerPushDevice } from '../services/push-service.js'
import { DEFAULT_BRANCH_PREFIX } from '../services/repo-service.js'
import { SETTING_LIMITS, updateSandboxSettings } from '../services/sandbox-service.js'

export const settingsRouter = Router()
settingsRouter.use(requireAuth)

const toSettingsDto = (
  user: Pick<
    User,
    | 'sandboxIdleMinutes'
    | 'sandboxDeleteDays'
    | 'prepareAhead'
    | 'defaultAgentCredentialId'
    | 'defaultModel'
    | 'defaultEffort'
    | 'defaultSandboxCredentialId'
    | 'defaultSize'
    | 'backgroundImage'
    | 'keybindings'
    | 'branchPrefix'
  >,
) => ({
  sandboxIdleMinutes: user.sandboxIdleMinutes,
  sandboxDeleteDays: user.sandboxDeleteDays,
  /** Sandboxes may be started, and environments saved, before a task asks for them. */
  prepareAhead: user.prepareAhead,
  /** What new tasks start with: the agent key (harness), model and effort. */
  defaults: {
    agentCredentialId: user.defaultAgentCredentialId,
    model: user.defaultModel,
    effort: user.defaultEffort,
    /** The sandbox key and machine size. */
    sandboxCredentialId: user.defaultSandboxCredentialId,
    size: user.defaultSize,
  },
  limits: SETTING_LIMITS,
  /** The new task page's picture, by its id (fetch it from /settings/background-image/<id>), or null. */
  backgroundImage: user.backgroundImage ? imageId(user.backgroundImage) : null,
  /** Pictures can be uploaded (R2 is set up). */
  uploadsEnabled: r2Enabled,
  /** Unused sandboxes are saved before they're deleted, and come back with the next message (R2 is set up). */
  snapshotsEnabled: r2Enabled,
  /** Keyboard shortcuts changed from their defaults: command id → its keys. The web app owns the commands. */
  keybindings: readKeybindings(user.keybindings),
  /** What work branches start with ("lunal/" unless changed; "" = nothing). */
  branchPrefix: user.branchPrefix ?? DEFAULT_BRANCH_PREFIX,
})

/** A prefix that still makes a valid branch name in front of "add-search-ab12cd": letters, digits, . _ - /, no "..", "//" or leading - or /. */
const branchPrefixSchema = z
  .string()
  .trim()
  .max(40)
  .refine((value) => value === '' || BRANCH_PATTERN.test(`${value}x`), 'Use letters, digits, “-”, “_”, “.” and “/”, as in a branch name.')

// --- Keyboard shortcuts ---

/** At most this many changed commands, and keys per command. */
const MAX_KEYBINDING_COMMANDS = 256
const MAX_KEYS_PER_COMMAND = 4
const keybindingsSchema = z
  .record(
    z
      .string()
      .regex(/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/)
      .max(64),
    z.array(z.string().trim().min(1).max(48)).max(MAX_KEYS_PER_COMMAND),
  )
  .refine((value) => Object.keys(value).length <= MAX_KEYBINDING_COMMANDS, { message: 'Too many shortcuts.' })

/** What's stored, or nothing if it no longer reads as shortcuts. */
const readKeybindings = (value: unknown): Record<string, string[]> => {
  const parsed = keybindingsSchema.safeParse(value)
  return parsed.success ? parsed.data : {}
}

// --- The new task page's picture ---

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** The file's own first bytes, not the name or the header, decide its type. */
const imageType = (bytes: Uint8Array): { type: string; ext: string } | null => {
  const at = (offset: number, ...values: number[]) => values.every((value, i) => bytes[offset + i] === value)
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return { type: 'image/png', ext: 'png' }
  if (at(0, 0xff, 0xd8, 0xff)) return { type: 'image/jpeg', ext: 'jpg' }
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { type: 'image/webp', ext: 'webp' }
  return null
}
const imageId = (key: string) => key.split('/').pop()!
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }

const { sandboxIdleMinutes: idle, sandboxDeleteDays: days } = SETTING_LIMITS

settingsRouter.get('/', (req, res) => {
  res.json({ data: toSettingsDto(req.user!) })
})

settingsRouter.patch('/', async (req, res) => {
  const body = z
    .object({
      sandboxIdleMinutes: z.number().int().min(idle.min).max(idle.max).optional(),
      sandboxDeleteDays: z.number().int().min(days.min).max(days.max).optional(),
      prepareAhead: z.boolean().optional(),
      defaults: z
        .object({
          agentCredentialId: z.string().min(1).max(64).nullable().optional(),
          model: z.string().trim().max(128).nullable().optional(),
          effort: z.string().trim().max(16).nullable().optional(),
          sandboxCredentialId: z.string().min(1).max(64).nullable().optional(),
          size: z.enum(MACHINE_SIZES).nullable().optional(),
        })
        .optional(),
      /** The whole set of changed shortcuts, replacing what's stored. Null puts every default back. */
      keybindings: keybindingsSchema.nullable().optional(),
      branchPrefix: branchPrefixSchema.optional(),
    })
    .parse(req.body)
  const { defaults, keybindings, branchPrefix, ...sandbox } = body
  if (branchPrefix !== undefined) {
    await prisma.user.update({
      where: { id: req.user!.id },
      data: { branchPrefix: branchPrefix === DEFAULT_BRANCH_PREFIX ? null : branchPrefix },
    })
  }
  if (defaults?.agentCredentialId) await getCredential(req.user!.id, defaults.agentCredentialId, 'AGENT')
  if (defaults?.sandboxCredentialId) await getCredential(req.user!.id, defaults.sandboxCredentialId, 'SANDBOX')
  if (keybindings !== undefined) {
    await prisma.user.update({
      where: { id: req.user!.id },
      data: { keybindings: keybindings && Object.keys(keybindings).length ? keybindings : Prisma.DbNull },
    })
  }
  const user = await updateSandboxSettings(req.user!.id, {
    ...sandbox,
    ...(defaults?.agentCredentialId !== undefined && { defaultAgentCredentialId: defaults.agentCredentialId }),
    ...(defaults?.model !== undefined && { defaultModel: defaults.model || null }),
    ...(defaults?.effort !== undefined && { defaultEffort: defaults.effort || null }),
    ...(defaults?.sandboxCredentialId !== undefined && { defaultSandboxCredentialId: defaults.sandboxCredentialId }),
    ...(defaults?.size !== undefined && { defaultSize: defaults.size }),
  })
  res.json({ data: toSettingsDto(user) })
})

/** The phone they're signed in on, to tell it when an agent finishes. */
settingsRouter.put('/push-device', async (req, res) => {
  const { token } = z
    .object({
      token: z
        .string()
        .max(200)
        .regex(/^Expo(nent)?PushToken\[[^\]]+\]$/),
    })
    .parse(req.body)
  await registerPushDevice(req.user!.id, token)
  res.json({ data: { registered: true } })
})

settingsRouter.put('/background-image', express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }), async (req, res) => {
  if (!r2Enabled) throw new HttpError(503, 'uploads_unavailable', 'Uploads are not set up on this server.')
  const bytes = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : new Uint8Array()
  const kind = imageType(bytes)
  if (!kind) throw new HttpError(400, 'invalid_image', 'Use a PNG, JPEG or WebP picture.')
  const user = req.user!
  const key = `backgrounds/${user.id}/${randomUUID()}.${kind.ext}`
  await putObject(key, bytes, kind.type)
  const updated = await prisma.user.update({ where: { id: user.id }, data: { backgroundImage: key } })
  if (user.backgroundImage) await deleteObject(user.backgroundImage).catch(() => {})
  res.json({ data: toSettingsDto(updated) })
})

settingsRouter.delete('/background-image', async (req, res) => {
  const user = req.user!
  const updated = await prisma.user.update({ where: { id: user.id }, data: { backgroundImage: null } })
  if (user.backgroundImage && r2Enabled) await deleteObject(user.backgroundImage).catch(() => {})
  res.json({ data: toSettingsDto(updated) })
})

// Only your current picture; its id changes with every upload, so it's cached for good.
settingsRouter.get('/background-image/:id', async (req, res) => {
  const key = req.user!.backgroundImage
  if (!key || !r2Enabled || imageId(key) !== req.params.id) throw new HttpError(404, 'not_found', 'No such picture.')
  const object = await getObject(key)
  if (!object) throw new HttpError(404, 'not_found', 'No such picture.')
  res.set({
    'Content-Type': TYPES[key.split('.').pop()!] ?? 'application/octet-stream',
    'Cache-Control': 'private, max-age=31536000, immutable',
  })
  res.send(Buffer.from(await object.arrayBuffer()))
})
