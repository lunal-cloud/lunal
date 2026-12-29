import { expect, test, vi } from 'vitest'
import { LineRpc } from '../src/agents/line-rpc.ts'

/** A stream the test pushes to: what a child process's stdout or stderr would be. */
class FakeStream implements AsyncIterable<Uint8Array> {
  private chunks: Uint8Array[] = []
  private waiting: ((result: IteratorResult<Uint8Array>) => void) | null = null
  private ended = false

  push(text: string) {
    const chunk = new TextEncoder().encode(text)
    if (this.waiting) {
      const resolve = this.waiting
      this.waiting = null
      resolve({ value: chunk, done: false })
    } else this.chunks.push(chunk)
  }

  end() {
    this.ended = true
    this.waiting?.({ value: undefined, done: true })
    this.waiting = null
  }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    return {
      next: () => {
        const chunk = this.chunks.shift()
        if (chunk) return Promise.resolve({ value: chunk, done: false })
        if (this.ended) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiting = resolve))
      },
    }
  }
}

/** A child process whose streams the test drives. */
const fakeProc = () => {
  const stdout = new FakeStream()
  const stderr = new FakeStream()
  let exit: (code: number) => void = () => {}
  const exited = new Promise<number>((resolve) => (exit = resolve))
  return { stdout, stderr, stdin: { write: vi.fn(), flush: vi.fn() }, kill: vi.fn(), exited, exit }
}

const options = () => ({
  jsonrpcField: false,
  onNotification: vi.fn(),
  onRequest: vi.fn(async () => null),
  onExit: vi.fn(),
})

test('a line of JSON that is not an object is not a message', async () => {
  const proc = fakeProc()
  const rpc = new LineRpc(proc as never, options())
  const answer = rpc.request('ping')
  for (const line of ['null', '42', '[]', '"a string"', 'true']) proc.stdout.push(`${line}\n`)
  proc.stdout.push('{"id":1,"result":"pong"}\n')
  await expect(answer).resolves.toBe('pong')
  proc.exit(0)
})

test('a notification is delivered, and an error answer rejects', async () => {
  const proc = fakeProc()
  const opts = options()
  const rpc = new LineRpc(proc as never, opts)
  proc.stdout.push('{"method":"session/update","params":{}}\n')
  await vi.waitFor(() => expect(opts.onNotification).toHaveBeenCalledWith('session/update', {}))

  const failed = rpc.request('nope')
  proc.stdout.push('{"id":1,"error":{"code":-32601,"message":"no such method"}}\n')
  await expect(failed).rejects.toThrow('no such method')
  proc.exit(0)
})
