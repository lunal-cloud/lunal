import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { instaboxProvider } from '../src/sandbox/providers/instabox.ts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const credentials = { apiKey: 'key' }

interface Call {
  request: string
  body: any
  query: string
}
type Answer = Response | object

const refusal = (status: number, code: string) => Response.json({ error: { code, message: code } }, { status })

/** Instabox's API: each request's answers in turn, the last one staying. */
const fakeInstabox = (answers: Record<string, Answer[]>) => {
  const calls: Call[] = []
  const asked = new Map<string, number>()
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const request = `${init.method ?? 'GET'} ${url.pathname.replace('/v1', '')}`
    calls.push({ request, query: url.search, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const list = answers[request]
    if (!list) throw new Error(`Unexpected request: ${request}`)
    const turn = asked.get(request) ?? 0
    asked.set(request, turn + 1)
    const answer = list[Math.min(turn, list.length - 1)]!
    return answer instanceof Response ? answer.clone() : Response.json(answer)
  })
  return { calls, to: (request: string) => calls.filter((call) => call.request === request) }
}

/** The result of a call with its waits skipped, or the error it threw. */
const run = async <T>(promise: Promise<T>) => {
  const result = promise.catch((error: Error) => error)
  await vi.runAllTimersAsync()
  return result
}

const created = { id: 'op', machineId: 'box', type: 'create', state: 'succeeded' }
const queued = { ...created, state: 'queued' }
const create = (input: Partial<Parameters<typeof instaboxProvider.create>[1]> = {}) =>
  run(instaboxProvider.create(credentials, { sandboxId: 'S1', timeoutMs: 15 * 60_000, pauseWhenIdle: true, labels: {}, ...input }))

describe('Instabox variables', () => {
  test('ones a create refuses are set in the profile instead', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    expect(await create({ env: { FOO: 'a', SSH_PRIVATE_KEY: 'k', PATH: '/mine', HOME: '/x' } })).toMatchObject({ externalId: 'box' })
    expect(api.to('POST /machines')[0]!.body.env).toEqual({ FOO: 'a' })
    expect(api.to('POST /machines/box/exec')[0]!.body.stdin).toBe(
      `[ -n "\${SSH_PRIVATE_KEY+x}" ] || export SSH_PRIVATE_KEY='k'\nexport PATH='/mine':"$PATH"\n`,
    )
  })

  test('ones past 32 KiB go in the profile too', async () => {
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    await create({ env: { A: 'x'.repeat(20_000), B: 'y'.repeat(20_000), C: 'z' } })
    expect(Object.keys(api.to('POST /machines')[0]!.body.env)).toEqual(['A', 'C'])
    expect(api.to('POST /machines/box/exec')[0]!.body.stdin).toBe(`[ -n "\${B+x}" ] || export B='${'y'.repeat(20_000)}'\n`)
  })

  test('ones past the 128 a create takes go in the profile too', async () => {
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    await create({ env: Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`V${i}`, 'x'])) })
    expect(Object.keys(api.to('POST /machines')[0]!.body.env)).toHaveLength(128)
    expect(api.to('POST /machines/box/exec')[0]!.body.stdin).toMatch(/export V128='x'\n.*export V129='x'\n$/)
  })

  test('Windows takes them at create, but for the reserved ones, in any case', async () => {
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    await create({ os: 'windows', env: { FOO: 'a', Path: '/c/mine' } })
    expect(api.to('POST /machines')[0]!.body.env).toEqual({ FOO: 'a' })
    expect(api.to('POST /machines/box/exec')[0]!.body.stdin).toBe(`export PATH='/c/mine':"$PATH"\n`)
  })

  test("a Mac's shell names are refused on Macs only", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = fakeInstabox({ 'POST /machines': [created] })
    await create({ env: { status: 'a' } })
    await create({ os: 'macos', env: { status: 'a', FOO: 'b', SSH_KEY: 'c' } })
    expect(api.calls.map((call) => call.body.env)).toEqual([{ status: 'a' }, { FOO: 'b' }])
    expect(warn).toHaveBeenCalledTimes(2)
  })

  test.each([{ snapshot: 'snap' }, { template: 'saved' }])("another sandbox's are removed (%o)", async (from) => {
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    await create({ ...from, env: { FOO: 'a' } })
    expect(api.to('POST /machines/box/exec').map((call) => call.body.cmd)).toEqual(['set -e\nrm -f "$HOME/.lunal/env"'])
  })

  test('nothing is run in the sandbox when a create takes them all', async () => {
    const api = fakeInstabox({ 'POST /machines': [created] })
    await create({ env: { FOO: 'a' } })
    expect(api.calls).toHaveLength(1)
  })

  describe('in a login shell', () => {
    let home: string
    const bash = (args: string[], input = '', env = {}) =>
      spawnSync('bash', args, { input, encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH, ...env } })
    /** Makes a sandbox with these variables, its commands run here. */
    const setUp = async (env: Record<string, string>) => {
      const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
      await create({ env })
      for (const { body } of api.to('POST /machines/box/exec')) expect(bash(['-c', body.cmd], body.stdin).status).toBe(0)
    }
    const print = (format: string, env = {}) => bash(['-lc', `printf %s "${format}"`], '', env).stdout

    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'lunal-instabox-'))
    })
    afterEach(() => rmSync(home, { recursive: true, force: true }))

    test('the profile keeps its own lines, and reads the variables once', async () => {
      writeFileSync(join(home, '.profile'), 'export OWN=1')
      const env = { SSH_KEY: `a'b "c" $d}\ne`, PATH: '/mine' }
      await setUp(env)
      await setUp(env)
      expect(bash(['-c', 'grep -c "^if" "$HOME/.profile"']).stdout.trim()).toBe('1')
      expect(print('$OWN|$SSH_KEY|$PATH')).toMatch(/^1\|a'b "c" \$d}\ne\|\/mine:.+/s)
    })

    test('a value changed or emptied later stays', async () => {
      await setUp({ SSH_KEY: 'old', USER: 'app' })
      expect(print('$SSH_KEY', { SSH_KEY: 'new' })).toBe('new')
      expect(print('$SSH_KEY', { SSH_KEY: '' })).toBe('')
      expect(print('$USER', { USER: 'new' })).toBe('new')
    })

    test("one set over the system's own value", async () => {
      await setUp({ USER: 'app' })
      expect(print('$USER', { USER: userInfo().username })).toBe('app')
    })

    test.each(['', ':', ':/mine:', '/mine::/other:'])('PATH %o never adds the current folder', async (path) => {
      await setUp({ PATH: path })
      const before = print('$PATH')
      expect(before.split(':')).not.toContain('')
      expect(before.startsWith('/mine:')).toBe(path.includes('/mine'))
    })

    test('a new profile still loads ~/.bashrc', async () => {
      writeFileSync(join(home, '.bashrc'), 'export RC=1')
      await setUp({ SSH_KEY: 'k' })
      expect(print('$RC|$SSH_KEY')).toBe('1|k')
    })
  })
})

describe('Instabox idle pause', () => {
  test.each([
    [1, 300],
    [15, 900],
    [30, undefined],
    [60, undefined],
  ])('%i idle minutes', async (minutes, seconds) => {
    const api = fakeInstabox({ 'POST /machines': [created] })
    await create({ timeoutMs: minutes * 60_000 })
    expect(api.to('POST /machines')[0]!.body.autoSuspendAfterSeconds).toBe(seconds)
  })

  test("the free plan's stays as it is", async () => {
    const api = fakeInstabox({ 'POST /machines': [refusal(403, 'spec_not_allowed'), created] })
    expect(await create()).toMatchObject({ externalId: 'box' })
    expect(api.to('POST /machines').map((call) => call.body.autoSuspendAfterSeconds)).toEqual([900, undefined])
  })

  test.each([
    [403, 'quota_exceeded'],
    [429, 'rate_limited'],
  ])('another refusal (%i) ends the create, with nothing to delete', async (status, code) => {
    const api = fakeInstabox({ 'POST /machines': [refusal(status, code)] })
    expect(await create()).toMatchObject({ kind: code })
    expect(api.calls).toHaveLength(1)
  })

  test('a sandbox that never pauses gets no lease', async () => {
    const api = fakeInstabox({ 'GET /machines/box': [{ id: 'box', state: 'running', autoSuspendAfterSeconds: 0 }] })
    await run(instaboxProvider.keepAwake!(credentials, 'box', 20 * 60_000))
    expect(api.calls).toHaveLength(1)
  })

  test("the lease leaves out the sandbox's own idle pause", async () => {
    const api = fakeInstabox({
      'GET /machines/box': [{ id: 'box', state: 'running', autoSuspendAfterSeconds: 900 }],
      'PUT /machines/box/activity-leases/lunal': [{}],
    })
    await run(instaboxProvider.keepAwake!(credentials, 'box', 20 * 60_000))
    expect(api.to('PUT /machines/box/activity-leases/lunal')[0]!.body).toEqual({ ttlSeconds: 300 })
  })
})

describe('Instabox create that fails', () => {
  test('goes on after one bad answer while waiting', async () => {
    const api = fakeInstabox({
      'POST /machines': [queued],
      'GET /operations/op': [new Response('bad gateway', { status: 502 }), created],
    })
    expect(await create()).toMatchObject({ externalId: 'box' })
    expect(api.to('DELETE /machines/box')).toHaveLength(0)
  })

  test.each([
    ['its operation failed', { ...created, state: 'failed', error: { code: 'internal', message: 'no boot' } }, 'no boot'],
    ['nothing answers', new Response('bad gateway', { status: 502 }), 'bad gateway'],
  ])('deletes the sandbox when %s', async (_, answer, message) => {
    const api = fakeInstabox({ 'POST /machines': [queued], 'GET /operations/op': [answer], 'DELETE /machines/box': [{}] })
    expect(await create()).toMatchObject({ message: expect.stringContaining(message) })
    expect(api.to('DELETE /machines/box')).toHaveLength(1)
  })

  test("deletes the sandbox when its variables can't be set", async () => {
    const api = fakeInstabox({
      'POST /machines': [created],
      'POST /machines/box/exec': [{ exitCode: 1, stderr: 'disk full' }],
      'DELETE /machines/box': [{}],
    })
    expect(await create({ env: { SSH_KEY: 'k' } })).toMatchObject({ message: expect.stringContaining('disk full') })
    expect(api.to('DELETE /machines/box')).toHaveLength(1)
  })
})

describe('Instabox cleanup of a failed create', () => {
  const badGateway = () => new Response('bad gateway', { status: 502 })
  const failed = { ...created, state: 'failed', error: { code: 'internal', message: 'no boot' } }

  test.each([
    ['no answer', { 'POST /machines': [badGateway()] }],
    ['an answer without its id', { 'POST /machines': [{ ...queued, machineId: undefined }], 'GET /operations/op': [badGateway()] }],
  ])('finds the sandbox by its label after %s', async (_, answers) => {
    const api = fakeInstabox({ ...answers, 'GET /machines': [{ machines: [{ id: 'lost' }] }], 'DELETE /machines/lost': [{}] })
    expect(await create({ labels: { app: 'lunal' } })).toBeInstanceOf(Error)
    const { metadata } = api.to('POST /machines')[0]!.body
    expect(metadata.app).toBe('lunal')
    expect(new URLSearchParams(api.to('GET /machines')[0]!.query).get('metadata')).toBe(`lunal-create:${metadata['lunal-create']}`)
    expect(api.to('DELETE /machines/lost')).toHaveLength(1)
  })

  test('goes on after a delete that fails', async () => {
    const api = fakeInstabox({ 'POST /machines': [failed], 'DELETE /machines/box': [badGateway(), badGateway(), {}] })
    expect(await create()).toMatchObject({ message: expect.stringContaining('no boot') })
    expect(api.to('DELETE /machines/box')).toHaveLength(3)
  })

  test('deletes one whose create outlasts the wait, once it ends', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let deleted = 0
    const until = Date.now() + 20 * 60_000
    vi.stubGlobal('fetch', async (_: URL, init: RequestInit) => {
      if (init.method === 'POST') return Response.json(queued)
      if (init.method === 'DELETE') {
        if (Date.now() < until) return refusal(409, 'operation_conflict')
        deleted++
        return Response.json({})
      }
      await new Promise((resolve) => setTimeout(resolve, 25_000))
      return Response.json(queued)
    })
    expect(await create()).toMatchObject({ kind: 'timeout' })
    expect(deleted).toBe(1)
    expect(warn).not.toHaveBeenCalled()
  })

  test("says which one it couldn't delete", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fakeInstabox({ 'POST /machines': [failed], 'DELETE /machines/box': [refusal(403, 'missing_scope')] })
    await create()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('left behind'), 'box', 'missing_scope')
  })
})

describe('Instabox keepAwake', () => {
  test('waits for a sandbox that is starting', async () => {
    const api = fakeInstabox({
      'GET /machines/box': [{ id: 'box', state: 'resuming' }],
      'PUT /machines/box/activity-leases/lunal': [
        refusal(409, 'machine_not_running'),
        refusal(503, 'host_unavailable'),
        refusal(409, 'machine_not_running'),
        {},
      ],
    })
    expect(await run(instaboxProvider.keepAwake!(credentials, 'box', 60_000))).toBeUndefined()
    expect(api.to('PUT /machines/box/activity-leases/lunal')).toHaveLength(4)
  })

  test("doesn't wait for one that failed", async () => {
    const api = fakeInstabox({
      'GET /machines/box': [{ id: 'box', state: 'error' }],
      'PUT /machines/box/activity-leases/lunal': [refusal(409, 'machine_not_running')],
    })
    expect(await run(instaboxProvider.keepAwake!(credentials, 'box', 60_000))).toBeInstanceOf(Error)
    expect(api.calls).toHaveLength(2)
  })

  test.each(['operation_conflict', 'machine_not_running'])('resumes a sandbox caught as it pauses (%s)', async (code) => {
    const api = fakeInstabox({
      'GET /machines/box': [
        { id: 'box', state: 'running' },
        { id: 'box', state: 'suspended' },
      ],
      'POST /machines/box/resume': [{ ...created, type: 'resume' }],
      'PUT /machines/box/activity-leases/lunal': [refusal(409, code), {}],
    })
    expect(await run(instaboxProvider.keepAwake!(credentials, 'box', 60_000))).toBeUndefined()
    expect(api.to('POST /machines/box/resume')).toHaveLength(1)
    expect(api.to('PUT /machines/box/activity-leases/lunal')).toHaveLength(2)
  })
})

describe('Instabox exec', () => {
  const exec = async (result: object) => {
    fakeInstabox({ 'POST /machines/box/exec': [{ exitCode: 0, ...result }] })
    return instaboxProvider.exec(credentials, 'box', { command: 'x', timeoutMs: 1_000 })
  }

  test('says when Instabox cut the output', async () => {
    const result = await exec({ stdout: 'x'.repeat(1024 * 1024), stderr: 'short', truncated: true })
    expect(result.stdout).toMatch(/x\n\[output truncated at 1048576 bytes\]$/)
    expect(result.stderr).toBe('short')
  })

  test('says so for output cut shorter, on the longer stream', async () => {
    const result = await exec({ stdout: 'short', stderr: 'x'.repeat(600_000), truncated: true })
    expect(result.stdout).toBe('short')
    expect(result.stderr).toMatch(/x\n\[output truncated at 1048576 bytes\]$/)
  })

  test("leaves output that wasn't cut alone", async () => {
    expect((await exec({ stdout: 'x'.repeat(1024 * 1024) })).stdout).toHaveLength(1024 * 1024)
  })
})
