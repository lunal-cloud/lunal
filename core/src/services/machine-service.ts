import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { MachineFacts } from '@lunal/shared'
import { env } from '../config/env.js'
import { badRequest, conflict, HttpError, notFoundError } from '../lib/http-error.js'
import { newMachineToken, newPairingCode, pairingCodeHash, parseMachineToken, sameHash } from '../lib/machine-token.js'
import { prisma } from '../lib/prisma.js'
import { getCredential, isUniqueViolation, MAX_CREDENTIALS_PER_USER, sealCredentials } from './credential-service.js'
import { disconnectMachine, isMachineOnline } from './machine-gateway.js'

/*
 * Pairs a machine the user owns. Settings shows a command with a short-lived
 * code; `lunal-cli worker connect` on the machine trades the code for a token.
 * The machine is then a sandbox credential like any provider key, so tasks,
 * sizes and defaults need nothing of their own. Pairing one again keeps the
 * credential and the machine's id (its containers carry it) and replaces the
 * token.
 */

export const MACHINE_PROVIDER = 'machine'
const CODE_TTL_MS = 10 * 60_000
const LABEL_TRIES = 3
/** Pairings are kept this long past their time, for the dialog still asking about one. */
const KEEP_PAIRINGS_MS = 24 * 60 * 60_000

/** Says a pairing's id once its code is used, to answer the dialog waiting on it. In-process, like the machines' connections. */
const paired = new EventEmitter().setMaxListeners(0)

const pairingInvalid = () => badRequest('pairing_invalid', 'This code has expired or was already used. Make a new one in Lunal.')

/** This server's address for the machine, over http(s): the CLI pairs over it, then opens its WebSocket. */
const workerUrl = () => {
  if (!env.SANDBOX_API_URL) {
    throw new HttpError(503, 'sandbox_api_url_missing', 'Set SANDBOX_API_URL so your machine can reach this server.')
  }
  return env.SANDBOX_API_URL.replace(/^ws(s?):/, 'http$1:').replace(/\/$/, '')
}

/** `text` as one word of a shell command. */
const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** Makes a code, for a new machine or (with its credential) to pair one again. Cancels the user's unused ones. */
export const createPairing = async (userId: string, { credentialId }: { credentialId?: string }) => {
  const url = workerUrl()
  if (credentialId) {
    const credential = await getCredential(userId, credentialId, 'SANDBOX')
    if (credential.provider !== MACHINE_PROVIDER) throw badRequest('not_a_machine', 'Only your own machines are paired.')
  }
  await prisma.machinePairing.deleteMany({
    where: {
      OR: [
        { userId, usedAt: null },
        // Anyone's old ones, as nothing else clears them.
        { expiresAt: { lt: new Date(Date.now() - KEEP_PAIRINGS_MS) } },
      ],
    },
  })
  const code = newPairingCode()
  const pairing = await prisma.machinePairing.create({
    data: { userId, credentialId: credentialId ?? null, codeHash: pairingCodeHash(code), expiresAt: new Date(Date.now() + CODE_TTL_MS) },
  })
  return {
    id: pairing.id,
    // The code is piped in (`echo` is the shell's own): as an argument, every user of the machine could read it.
    command: `echo ${code} | npx lunal-cli@latest worker connect --url ${shellQuote(url)}`,
    expiresAt: pairing.expiresAt,
  }
}

/** `hostname`, or with the first number that makes it free. */
const freeLabel = (hostname: string, taken: Set<string>) => {
  for (let n = 1; ; n++) {
    const label = n === 1 ? hostname : `${hostname.slice(0, 55)} ${n}`
    if (!taken.has(label)) return label
  }
}

/**
 * Trades a code for the machine's token. Everything or nothing: a refused claim
 * doesn't spend the code. `machineId` is what the computer is paired as now:
 * then only a code to pair that same machine again will do, as another would
 * leave its containers with no one to manage them.
 */
export const claimPairing = async (input: { code: string; machine: MachineFacts; version: string; machineId?: string }) => {
  const codeHash = pairingCodeHash(input.code)
  const { hostname, cpus, memoryGB } = input.machine
  const facts = { hostname, cpus, memoryGB, workerVersion: input.version }

  const claim = () =>
    prisma.$transaction(async (tx) => {
      // Of two claims at once, the second waits on the first's row and then finds it used.
      const { count } = await tx.machinePairing.updateMany({
        where: { codeHash, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      })
      const pairing = count === 1 ? await tx.machinePairing.findUnique({ where: { codeHash } }) : null
      if (!pairing) throw pairingInvalid()
      const { userId } = pairing
      const samePairing = (machineId?: string) => {
        if (!input.machineId || input.machineId === machineId) return
        throw conflict(
          'already_paired',
          'This computer is already paired with Lunal. Use Pair again in its menu, or unpair it first with `lunal-cli worker remove`.',
        )
      }

      if (pairing.credentialId) {
        const machine = await tx.machine.findUnique({ where: { credentialId: pairing.credentialId } })
        if (!machine) throw pairingInvalid()
        samePairing(machine.id)
        const { token, hash } = newMachineToken(machine.id)
        await tx.machine.update({ where: { id: machine.id }, data: { ...facts, tokenHash: hash } })
        // Touches the credential too, so its cached size limits are read again.
        const credential = await tx.providerCredential.update({
          where: { id: pairing.credentialId },
          data: { status: 'VALID', lastVerifiedAt: new Date(), lastError: null },
        })
        return { pairingId: pairing.id, again: true, machineId: machine.id, token, name: credential.label }
      }

      samePairing()
      const labels = await tx.providerCredential.findMany({ where: { userId }, select: { label: true } })
      if (labels.length >= MAX_CREDENTIALS_PER_USER) {
        throw conflict('credential_limit', `You can connect up to ${MAX_CREDENTIALS_PER_USER} credentials. Remove one in Lunal first.`)
      }
      const machineId = randomBytes(12).toString('hex')
      const { token, hash } = newMachineToken(machineId)
      const credential = await tx.providerCredential.create({
        data: {
          userId,
          kind: 'SANDBOX',
          provider: MACHINE_PROVIDER,
          label: freeLabel(hostname, new Set(labels.map((row) => row.label))),
          secret: sealCredentials(userId, MACHINE_PROVIDER, { machineId }),
          hint: '',
          status: 'VALID',
          lastVerifiedAt: new Date(),
        },
      })
      await tx.machine.create({ data: { ...facts, id: machineId, credentialId: credential.id, tokenHash: hash } })
      await tx.machinePairing.update({ where: { id: pairing.id }, data: { credentialId: credential.id } })
      return { pairingId: pairing.id, again: false, machineId, token, name: credential.label }
    })

  for (let attempt = 1; ; attempt++) {
    try {
      const { pairingId, again, ...result } = await claim()
      // The worker on the old token: gone for good.
      if (again) disconnectMachine(result.machineId, 'paired again')
      paired.emit(pairingId)
      return result
    } catch (error) {
      // Another key took the name meanwhile: the next try picks another.
      if (!isUniqueViolation(error) || attempt === LABEL_TRIES) throw error
    }
  }
}

/** How a pairing stands; while it's waiting, answers once it's used or after `waitMs`. */
export const waitForPairing = async (userId: string, id: string, waitMs: number) => {
  const read = async () => {
    const pairing = await prisma.machinePairing.findFirst({ where: { id, userId } })
    if (!pairing) throw notFoundError('This code was replaced by a newer one.')
    if (pairing.usedAt) return { status: 'paired' as const, credentialId: pairing.credentialId }
    if (pairing.expiresAt.getTime() <= Date.now()) return { status: 'expired' as const, credentialId: null }
    return { status: 'waiting' as const, credentialId: null }
  }
  let heard = () => {}
  // Listening before the first read, so a claim in between isn't missed.
  const used = new Promise<void>((resolve) => (heard = resolve))
  paired.once(id, heard)
  const timer = setTimeout(heard, waitMs)
  try {
    const now = await read()
    if (now.status !== 'waiting' || waitMs <= 0) return now
    await used
    return await read()
  } finally {
    clearTimeout(timer)
    paired.off(id, heard)
  }
}

/** Whether a worker's token still counts. */
export const isMachineToken = async (token: string) => {
  const parsed = parseMachineToken(token)
  const machine = parsed && (await prisma.machine.findUnique({ where: { id: parsed.machineId } }))
  return !!machine && sameHash(machine.tokenHash, parsed.hash)
}

/** Retires a worker's token, at its own request. The machine stays, to be paired again or removed in Settings. */
export const revokeMachineToken = async (token: string) => {
  const parsed = parseMachineToken(token)
  if (!parsed) return
  const { count } = await prisma.machine.updateMany({
    where: { id: parsed.machineId, tokenHash: parsed.hash },
    // The hash of a token nobody has.
    data: { tokenHash: newMachineToken(parsed.machineId).hash },
  })
  if (count) disconnectMachine(parsed.machineId, 'unpaired')
}

export interface MachineStatus extends Pick<MachineFacts, 'cpus' | 'memoryGB'> {
  online: boolean
  lastSeenAt: Date
}

/** Each machine credential's machine, by credential id. */
export const machineStatuses = async (credentialIds: string[]): Promise<Map<string, MachineStatus>> => {
  if (!credentialIds.length) return new Map()
  const machines = await prisma.machine.findMany({ where: { credentialId: { in: credentialIds } } })
  return new Map(
    machines.map(({ id, credentialId, cpus, memoryGB, lastSeenAt }) => [
      credentialId,
      { online: isMachineOnline(id), cpus, memoryGB, lastSeenAt },
    ]),
  )
}
