import { beforeEach, expect, test, vi } from 'vitest'

/** The few tables pairing touches, in memory, with transactions that roll back. */
const store = vi.hoisted(() => {
  type Row = Record<string, any>
  const tables = { machine: [] as Row[], machinePairing: [] as Row[], providerCredential: [] as Row[] }
  let ids = 0
  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (key === 'OR') return (want as Row[]).some((option) => matches(row, option))
      if (want === undefined) return true
      if (want && typeof want === 'object' && !(want instanceof Date)) {
        if ('gt' in want) return row[key] > want.gt
        if ('lt' in want) return row[key] < want.lt
        if ('in' in want) return want.in.includes(row[key])
      }
      return row[key] === want
    })
  const unique = (table: keyof typeof tables, row: Row, self?: Row) => {
    if (table !== 'providerCredential') return
    if (tables[table].some((other) => other !== self && other.userId === row.userId && other.label === row.label))
      throw Object.assign(new Error('unique'), { code: 'P2002' })
  }
  const model = (table: keyof typeof tables) => ({
    findUnique: async ({ where }: Row) =>
      ({ ...tables[table].find((row) => matches(row, where)) }).id ? { ...tables[table].find((row) => matches(row, where)) } : null,
    findFirst: async ({ where }: Row) => tables[table].map((row) => ({ ...row })).find((row) => matches(row, where)) ?? null,
    findMany: async ({ where }: Row) => tables[table].filter((row) => matches(row, where)).map((row) => ({ ...row })),
    count: async ({ where }: Row) => tables[table].filter((row) => matches(row, where)).length,
    create: async ({ data }: Row) => {
      const row = { id: `${table}-${++ids}`, usedAt: null, credentialId: null, createdAt: new Date(), lastSeenAt: new Date(), ...data }
      unique(table, row)
      tables[table].push(row)
      return { ...row }
    },
    update: async ({ where, data }: Row) =>
      Object.assign(
        tables[table].find((row) => matches(row, where))!,
        data,
      ),
    updateMany: async ({ where, data }: Row) => {
      const rows = tables[table].filter((row) => matches(row, where))
      for (const row of rows) Object.assign(row, data)
      return { count: rows.length }
    },
    deleteMany: async ({ where }: Row) => void (tables[table] = tables[table].filter((row) => !matches(row, where))),
    delete: async ({ where }: Row) => void (tables[table] = tables[table].filter((row) => !matches(row, where))),
  })
  const db: Row = { machine: model('machine'), machinePairing: model('machinePairing'), providerCredential: model('providerCredential') }
  db.sandbox = { findMany: async () => [] }
  let queue: Promise<unknown> = Promise.resolve()
  // One at a time, as the row lock on the pairing makes them.
  db.$transaction = (fn: (tx: Row) => Promise<unknown>) => {
    const run = queue.then(async () => {
      const before = structuredClone(tables)
      try {
        return await fn(db)
      } catch (error) {
        Object.assign(tables, before)
        throw error
      }
    })
    queue = run.catch(() => {})
    return run
  }
  return { tables, db }
})
const config = vi.hoisted(() => ({ url: 'https://api.example.com' as string | undefined }))
const gateway = vi.hoisted(() => ({ disconnectMachine: vi.fn(), isMachineOnline: vi.fn(() => true) }))

vi.mock('../src/lib/prisma.js', () => ({ prisma: store.db }))
vi.mock('../src/config/env.js', async (original) => {
  const { env } = await original<typeof import('../src/config/env.js')>()
  return { env: new Proxy(env, { get: (target, key) => (key === 'SANDBOX_API_URL' ? config.url : target[key as keyof typeof target]) }) }
})
vi.mock('../src/services/machine-gateway.js', async (original) => ({ ...(await original<object>()), ...gateway }))
vi.mock('../src/sandbox/registry.js', () => ({
  getProvider: (id: string) =>
    ({
      machine: { info: { id: 'machine', name: 'Your own machine', connect: 'pairing', fields: [], primaryField: '' } },
      modal: { info: { id: 'modal', name: 'Modal', fields: [] } },
    })[id],
}))

const { claimPairing, createPairing, machineStatuses, isMachineToken, revokeMachineToken, waitForPairing } =
  await import('../src/services/machine-service.js')
const credentials = await import('../src/services/credential-service.js')

const machine = { hostname: 'box', cpus: 8, memoryGB: 32 }
const claim = (code: string, facts = machine, machineId?: string) => claimPairing({ code, machine: facts, version: '0.2.0', machineId })
const codeIn = (command: string) => /^echo (\S+)/.exec(command)![1]!
const newCode = async (userId = 'u1', credentialId?: string) => codeIn((await createPairing(userId, { credentialId })).command)

beforeEach(() => {
  store.tables.machine = []
  store.tables.machinePairing = []
  store.tables.providerCredential = []
  config.url = 'https://api.example.com'
  vi.clearAllMocks()
})

test('gives the whole command to paste, good for ten minutes', async () => {
  const { command, expiresAt } = await createPairing('u1', {})
  expect(command).toMatch(/^echo [2-9A-Z]{5}-[2-9A-Z]{5} \| npx lunal-cli@latest worker connect --url 'https:\/\/api\.example\.com'$/)
  expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(9.9 * 60_000)
  expect(JSON.stringify(store.tables.machinePairing)).not.toContain(codeIn(command))
})

test('needs an address the machine can reach', async () => {
  config.url = undefined
  await expect(createPairing('u1', {})).rejects.toMatchObject({ code: 'sandbox_api_url_missing' })
})

test('a used code makes the machine a sandbox provider, and its token works', async () => {
  const { token, name, machineId } = await claim(await newCode())
  expect(name).toBe('box')
  expect(store.tables.providerCredential).toMatchObject([
    { userId: 'u1', kind: 'SANDBOX', provider: 'machine', label: 'box', status: 'VALID' },
  ])
  expect(await isMachineToken(token)).toBe(true)
  expect(await isMachineToken(`${token.slice(0, -1)}!`)).toBe(false)
  expect(JSON.stringify(store.tables.machine)).not.toContain(token)
  expect(credentials.revealCredentials(store.tables.providerCredential[0] as never)).toEqual({ machineId })
})

test('expired, used and unknown codes are all refused the same way', async () => {
  const used = await newCode()
  await claim(used)
  const expired = await newCode()
  store.tables.machinePairing.at(-1)!.expiresAt = new Date(Date.now() - 1)
  for (const code of [used, expired, 'AAAAA-AAAAA'])
    await expect(claim(code)).rejects.toMatchObject({ status: 400, code: 'pairing_invalid' })
})

test('two claims at once pair one machine', async () => {
  const code = await newCode()
  const results = await Promise.allSettled([claim(code), claim(code)])
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(store.tables.machine).toHaveLength(1)
})

test('a new code cancels the one before', async () => {
  const first = await newCode()
  await newCode()
  await expect(claim(first)).rejects.toMatchObject({ code: 'pairing_invalid' })
})

test('at the limit of keys, the code isn’t spent', async () => {
  for (let i = 0; i < 20; i++) await store.db.providerCredential.create({ data: { userId: 'u1', label: `k${i}` } })
  const code = await newCode()
  await expect(claim(code)).rejects.toMatchObject({ code: 'credential_limit' })
  store.tables.providerCredential.pop()
  await expect(claim(code)).resolves.toMatchObject({ name: 'box' })
})

test('a second machine with the same hostname gets a number', async () => {
  await claim(await newCode())
  expect((await claim(await newCode())).name).toBe('box 2')
})

test('paired again: the same entry, with a new token and the old worker sent away', async () => {
  const first = await claim(await newCode())
  const credentialId = store.tables.providerCredential[0]!.id as string
  for (let i = 0; i < 19; i++) await store.db.providerCredential.create({ data: { userId: 'u1', label: `k${i}` } })
  const second = await claim(await newCode('u1', credentialId), { hostname: 'new-box', cpus: 2, memoryGB: 8 })
  expect(second).toMatchObject({ machineId: first.machineId, name: 'box' })
  expect(await isMachineToken(first.token)).toBe(false)
  expect(await isMachineToken(second.token)).toBe(true)
  expect(gateway.disconnectMachine).toHaveBeenCalledWith(first.machineId, 'paired again')
  expect(store.tables.machine).toMatchObject([{ credentialId, cpus: 2, memoryGB: 8, hostname: 'new-box' }])
})

test('only your own machines can be paired again', async () => {
  await claim(await newCode())
  const credentialId = store.tables.providerCredential[0]!.id as string
  await expect(createPairing('u2', { credentialId })).rejects.toMatchObject({ status: 404 })
  const modal = await store.db.providerCredential.create({ data: { userId: 'u1', kind: 'SANDBOX', provider: 'modal', label: 'Modal' } })
  await expect(createPairing('u1', { credentialId: modal.id })).rejects.toMatchObject({ code: 'not_a_machine' })
})

test('the dialog hears as soon as the machine is paired', async () => {
  const { id, command } = await createPairing('u1', {})
  expect(await waitForPairing('u1', id, 0)).toEqual({ status: 'waiting', credentialId: null })
  const waiting = waitForPairing('u1', id, 5_000)
  await claim(codeIn(command))
  expect(await waiting).toEqual({ status: 'paired', credentialId: store.tables.providerCredential[0]!.id })
  await expect(waitForPairing('u2', id, 0)).rejects.toMatchObject({ status: 404 })
})

test('an expired code says so', async () => {
  const { id } = await createPairing('u1', {})
  store.tables.machinePairing[0]!.expiresAt = new Date(Date.now() - 1)
  expect(await waitForPairing('u1', id, 5_000)).toEqual({ status: 'expired', credentialId: null })
})

test('says what each machine has and whether it’s online', async () => {
  await claim(await newCode())
  const credentialId = store.tables.providerCredential[0]!.id as string
  expect((await machineStatuses([credentialId])).get(credentialId)).toEqual({
    online: true,
    cpus: 8,
    memoryGB: 32,
    lastSeenAt: expect.any(Date),
  })
})

test('a machine is only made by pairing, and has no key to show or replace', async () => {
  await expect(credentials.createCredential('u1', { kind: 'SANDBOX', provider: 'machine', fields: {} })).rejects.toMatchObject({
    code: 'pairing_required',
  })
  await claim(await newCode())
  const id = store.tables.providerCredential[0]!.id as string
  await expect(credentials.updateCredential('u1', id, { fields: { machineId: 'other' } })).rejects.toMatchObject({
    code: 'pairing_required',
  })
  await expect(credentials.showCredential('u1', id)).rejects.toMatchObject({ code: 'pairing_required' })
})

test('removing a machine sends its worker away', async () => {
  const { machineId } = await claim(await newCode())
  await credentials.deleteCredential('u1', store.tables.providerCredential[0]!.id as string, vi.fn(), { destroySandboxes: true })
  expect(gateway.disconnectMachine).toHaveBeenCalledWith(machineId, 'machine removed')
})

test('a paired computer only takes a code for the machine it already is, and another isn’t spent', async () => {
  const { machineId } = await claim(await newCode())
  const credentialId = store.tables.providerCredential[0]!.id as string
  const another = await newCode()
  await expect(claim(another, machine, machineId)).rejects.toMatchObject({ code: 'already_paired' })
  await expect(claim(another)).resolves.toMatchObject({ name: 'box 2' })
  await expect(claim(await newCode('u1', credentialId), machine, 'other')).rejects.toMatchObject({ code: 'already_paired' })
  await expect(claim(await newCode('u1', credentialId), machine, machineId)).resolves.toMatchObject({ machineId })
})

test('a retired token no longer counts, and the machine can be paired again', async () => {
  const { token, machineId } = await claim(await newCode())
  await revokeMachineToken('nonsense')
  await revokeMachineToken(`${machineId}.${'x'.repeat(43)}`)
  expect(await isMachineToken(token)).toBe(true)
  expect(gateway.disconnectMachine).not.toHaveBeenCalled()
  await revokeMachineToken(token)
  expect(await isMachineToken(token)).toBe(false)
  expect(gateway.disconnectMachine).toHaveBeenCalledWith(machineId, 'unpaired')
  const again = await claim(await newCode('u1', store.tables.providerCredential[0]!.id as string))
  expect(again.machineId).toBe(machineId)
})

test('a new code clears everyone’s pairings of days ago', async () => {
  await claim(await newCode('u2'))
  store.tables.machinePairing[0]!.expiresAt = new Date(Date.now() - 2 * 24 * 60 * 60_000)
  await newCode()
  expect(store.tables.machinePairing).toMatchObject([{ userId: 'u1' }])
})
