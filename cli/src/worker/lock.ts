import { rm } from 'node:fs/promises'
import { connect, createServer, type Socket } from 'node:net'
import { join } from 'node:path'

/*
 * One worker per machine. The running one listens on a socket in its folder,
 * so a killed one never blocks the next (a pid file would, once the pid is
 * someone else's after a reboot), and `status` and `remove` can talk to it.
 */

const path = (dir: string) => join(dir, 'worker.sock')

/** Asks the running worker for its status, or to stop (answered once it has). Null when none is running. */
export const askWorker = (dir: string, question: 'status' | 'stop') =>
  new Promise<string | null>((resolve) => {
    let answer = ''
    const socket = connect(path(dir))
    socket.on('connect', () => socket.write(question))
    socket.on('data', (chunk) => (answer += chunk.toString()))
    socket.on('error', () => resolve(null))
    socket.on('close', () => resolve(answer))
  })

interface Worker {
  status(): string
  stop(): void
}

/** Takes the lock and gives how to release it, or null when a worker is running. */
export const takeLock = async (dir: string, worker: Worker) => {
  const waiting = new Set<Socket>()
  const listen = () =>
    new Promise<(() => Promise<void>) | null>((resolve, reject) => {
      const server = createServer((socket) => {
        waiting.add(socket)
        socket.on('close', () => waiting.delete(socket))
        socket.on('error', () => {})
        socket.on('data', (question) => {
          if (question.toString() === 'stop') worker.stop()
          else socket.end(worker.status())
        })
      })
      server.on('error', (error: NodeJS.ErrnoException) => (error.code === 'EADDRINUSE' ? resolve(null) : reject(error)))
      server.listen(path(dir), () =>
        resolve(
          () =>
            new Promise((released) => {
              server.close(() => released())
              for (const socket of waiting) socket.end()
            }),
        ),
      )
    })

  const taken = await listen()
  if (taken || (await askWorker(dir, 'status')) !== null) return taken
  // Left by a worker that was killed.
  await rm(path(dir), { force: true })
  return listen()
}
