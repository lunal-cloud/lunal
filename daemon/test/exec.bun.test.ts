import { afterEach, expect, test } from 'bun:test'
import { EXIT_GRACE_MS, exitAfterTimeoutKill, killRunningExecGroups, readExecStream, runCommand, signalExecKill } from '../src/exec.ts'

const tracked = new Set<number>()

const trackPid = (pid: number | null | undefined) => {
  if (pid) tracked.add(pid)
}

const pidsMatching = (pattern: string) => {
  const out = Bun.spawnSync(['bash', '-lc', `pgrep -f "${pattern}" 2>/dev/null || true`])
    .stdout.toString()
    .trim()
  const pids = out
    ? out
        .split('\n')
        .map((s) => Number(s.trim()))
        .filter((n) => n > 0)
    : []
  return pids.filter((pid) => {
    if (pid === process.pid) return false
    const args = Bun.spawnSync(['ps', '-p', String(pid), '-o', 'args=']).stdout.toString()
    if (!args.includes(pattern)) return false
    if (args.includes('pgrep -f') || args.includes('bun test')) return false
    const comm = Bun.spawnSync(['ps', '-p', String(pid), '-o', 'comm='])
      .stdout.toString()
      .trim()
    return comm === 'sleep' || comm === 'tail' || comm.startsWith('lunal-sleep-') || comm.startsWith('lunal-tail-')
  })
}

const killTracked = () => {
  for (const pid of tracked) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // gone or not a group leader
    }
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // gone
    }
  }
  tracked.clear()
}

afterEach(() => killTracked())

test('exitAfterTimeoutKill returns after grace when exited never settles', async () => {
  const start = Date.now()
  const code = await exitAfterTimeoutKill({ exited: new Promise<number>(() => {}) })
  expect(code).toBeNull()
  expect(Date.now() - start).toBeGreaterThanOrEqual(EXIT_GRACE_MS - 50)
  expect(Date.now() - start).toBeLessThan(EXIT_GRACE_MS + 500)
})

test('a short timeout ends promptly without leaving sleep children', async () => {
  const marker = `lunal-exec-${Date.now()}-${Math.random()}`
  const before = new Set(pidsMatching(`lunal-sleep-${marker}`))
  const start = Date.now()
  const result = await runCommand({
    command: `exec -a lunal-sleep-${marker} sleep 100 & exec -a lunal-sleep-${marker} sleep 100`,
    timeoutMs: 250,
  })
  const elapsed = Date.now() - start
  expect(result.timedOut).toBe(true)
  expect(elapsed).toBeLessThan(EXIT_GRACE_MS + 2_000)
  await Bun.sleep(300)
  for (const pid of pidsMatching(`lunal-sleep-${marker}`)) {
    if (!before.has(pid)) trackPid(pid)
  }
  const left = pidsMatching(`lunal-sleep-${marker}`).filter((pid) => !before.has(pid))
  expect(left.length).toBe(0)
})

test('readExecStream returns when a blocked read is cancelled', async () => {
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {})
    },
  })
  const abort = new AbortController()
  const reading = readExecStream(stream, abort.signal)
  await Bun.sleep(20)
  abort.abort()
  const start = Date.now()
  await reading
  expect(Date.now() - start).toBeLessThan(500)
})

test('timeout returns while a setsid grandchild keeps stdout open', async () => {
  const marker = `lunal-tail-${Date.now()}`
  const before = new Set(pidsMatching(marker))
  const start = Date.now()
  const result = await runCommand({
    command: `setsid bash -c "exec -a ${marker} tail -f /dev/null"`,
    timeoutMs: 250,
  })
  const elapsed = Date.now() - start
  expect(result.timedOut).toBe(true)
  expect(elapsed).toBeLessThan(5_000)
  await Bun.sleep(200)
  for (const pid of pidsMatching(marker).filter((p) => !before.has(p))) trackPid(pid)
})

test('timeout kills the command process group', async () => {
  const killed: { pid: number; signal: NodeJS.Signals | number | undefined }[] = []
  const kill = process.kill
  process.kill = (pid, signal) => {
    killed.push({ pid, signal })
    return kill(pid, signal)
  }
  try {
    await runCommand({ command: 'sleep 100 & sleep 100', timeoutMs: 200 })
    expect(killed.some((entry) => entry.pid < 0)).toBe(true)
  } finally {
    process.kill = kill
  }
})

test('kill errors besides ESRCH are logged and still try the direct pid', async () => {
  const kill = process.kill
  let direct = false
  process.kill = (pid, signal) => {
    if (pid < 0) throw Object.assign(new Error('not allowed'), { code: 'EPERM' })
    direct = true
    return kill(pid, signal)
  }
  try {
    const result = await runCommand({ command: 'sleep 2', timeoutMs: 80 })
    expect(result.timedOut).toBe(true)
    expect(direct).toBe(true)
  } finally {
    process.kill = kill
  }
})

test('signalExecKill sends nothing when the shell already exited', () => {
  const calls: number[] = []
  const fakeKill = (pid: number) => {
    calls.push(pid)
    return true
  }
  signalExecKill(4242, true, fakeKill)
  expect(calls).toEqual([])
  if (process.platform !== 'win32') {
    signalExecKill(4242, false, fakeKill)
    expect(calls).toEqual([-4242])
  }
})

test('killRunningExecGroups ends a long-running exec', async () => {
  const start = Date.now()
  const running = runCommand({ command: 'sleep 300', timeoutMs: 30_000 })
  await Bun.sleep(80)
  killRunningExecGroups()
  const result = await running
  expect(Date.now() - start).toBeLessThan(10_000)
  expect(result.timedOut || result.exitCode !== 0).toBe(true)
})

test('killTracked ends only processes the test started', async () => {
  const proc = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore', detached: true })
  trackPid(proc.pid)
  killTracked()
  const done = await Promise.race([proc.exited.then(() => true), Bun.sleep(500).then(() => false)])
  expect(done).toBe(true)
})
