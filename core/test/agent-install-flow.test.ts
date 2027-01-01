import { beforeEach, expect, it, vi } from 'vitest'
import { OUTDATED, weekOf } from '../src/agents/install.js'

const callSandbox = vi.fn()
const markSetup = vi.fn(async (_id: string, _done: Record<string, string | boolean>) => {})
vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }))
vi.mock('../src/services/daemon-service.js', () => ({ callSandbox, ensureDaemon: vi.fn() }))
vi.mock('../src/services/daemon-gateway.js', () => ({
  callDaemon: vi.fn(),
  followDaemon: vi.fn(),
  notifyDaemon: vi.fn(),
  waitForDaemon: vi.fn(),
}))
vi.mock('../src/services/sandbox-service.js', () => ({ holdSandbox: vi.fn() }))
vi.mock('../src/services/sandbox-vars.js', () => ({ liveSharedVars: vi.fn() }))
vi.mock('../src/services/sandbox-setup.js', () => ({ markSetup, setupKey: (value: string) => value, setupOf: () => ({}) }))
vi.mock('../src/services/credential-service.js', async () => {
  const { codex } = await import('../src/agents/more.js')
  return {
    agentSetup: vi.fn(),
    getCredential: vi.fn(async () => ({ id: 'c', provider: 'codex' })),
    keepRefreshedLogin: vi.fn(),
    requireAgent: () => codex,
    revealCredentials: () => ({ apiKey: 'sk-x' }),
  }
})
const { ensureAgentInstalled, installAgentAhead } = await import('../src/services/agent-run-service.js')

let sandboxes = 0
let sandboxId = ''
const phases: string[] = []
const ensure = (setup?: Record<string, string | boolean>) =>
  ensureAgentInstalled({
    userId: 'u',
    sandboxId,
    credential: { id: 'c', provider: 'codex' } as never,
    setup,
    onInstall: async (phase) => phases.push(phase),
  })
/** What the sandbox answers, in order. */
const answers = (...codes: (number | [number, string])[]) => {
  for (const code of codes) {
    const [exitCode, stdout] = Array.isArray(code) ? code : [code, '']
    callSandbox.mockResolvedValueOnce({ exitCode, stdout, stderr: '' })
  }
}
beforeEach(() => {
  sandboxId = `s${++sandboxes}`
  phases.length = 0
  callSandbox.mockReset()
  markSetup.mockClear()
})

it('updates an old agent once, and keeps telling the daemon which update it’s on', async () => {
  answers(OUTDATED, 0)
  const env = { LUNAL_AGENT_UPDATED: weekOf() }
  expect(await Promise.all([ensure(), ensure()])).toEqual([env, env])
  // One update, and both that wait for it are told.
  expect(phases).toEqual(['Updating Codex', 'Updating Codex'])
  expect(await ensure()).toEqual(env)
  expect(callSandbox).toHaveBeenCalledTimes(2)
  // And notes it on the sandbox's row, for after a core restart.
  expect(markSetup.mock.calls[0]![1]).toMatchObject({ 'agent-update:codex': weekOf() })
})

it('goes on with the old one when the update fails', async () => {
  answers(OUTDATED, 1, 0)
  expect(await ensure()).toEqual({})
  expect(phases).toEqual(['Updating Codex'])
  // Not tried again on every message.
  await ensure()
  expect(callSandbox).toHaveBeenCalledTimes(3)
})

it('installs it afresh when a failed update left none', async () => {
  answers(OUTDATED, 1, 1, 0)
  await ensure()
  expect(phases).toEqual(['Updating Codex', 'Installing Codex'])
})

it('installs a missing one, and says when that fails', async () => {
  answers(4, 0)
  expect(await ensure()).toEqual({})
  expect(phases).toEqual(['Installing Codex'])
  sandboxId += 'b'
  answers(4, 1)
  await expect(ensure()).rejects.toThrow('Couldn’t install Codex')
})

it('joins an install started ahead, and says what it’s doing', async () => {
  let finish = (_result: { exitCode: number; stdout: string; stderr: string }) => {}
  answers(4)
  callSandbox.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const ahead = installAgentAhead('u', { id: sandboxId, setup: null }, 'c')
  await vi.waitFor(() => expect(callSandbox).toHaveBeenCalledTimes(2))
  const run = ensure()
  await vi.waitFor(() => expect(phases).toEqual(['Installing Codex']))
  finish({ exitCode: 0, stdout: '', stderr: '' })
  expect(await run).toEqual({})
  await ahead
  expect(callSandbox).toHaveBeenCalledTimes(2)
})

it('leaves it to the run when installing ahead fails', async () => {
  answers(4, 1)
  await installAgentAhead('u', { id: sandboxId, setup: null }, 'c')
  answers(4, 0)
  expect(await ensure()).toEqual({})
  expect(phases).toEqual(['Installing Codex'])
})

it('picks up the update the sandbox says it’s on', async () => {
  answers([0, '2971'])
  expect(await ensure()).toEqual({ LUNAL_AGENT_UPDATED: '2971' })
  expect(phases).toEqual([])
})
