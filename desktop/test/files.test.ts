import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, test, vi } from 'vitest'
import type { SavedCopy } from '../src/copies.ts'

const data = mkdtempSync(join(tmpdir(), 'lunal-copies-'))
afterAll(() => rmSync(data, { recursive: true, force: true }))

/** What the editor was last asked to open. */
let opened: string[] = []
vi.mock('electron', () => ({ app: { getPath: () => data }, Notification: class {} }))
vi.mock('../src/editors.ts', () => ({
  openIn: async (_editor: unknown, files: string[]) => {
    opened = files
    return true
  },
}))
const { copies, keptCopies, openCopies, settleCopy, startCopies } = await import('../src/files.ts')

/** What the page was given. */
const saved: SavedCopy[] = []
const launch = () =>
  startCopies(
    (copy) => saved.push(copy) > 0,
    () => {},
  )
await launch()
beforeEach(() => void (saved.length = 0))

const open = async (taskId: string, files: Record<string, string>, replaceKept = false) => {
  await openCopies({ taskId, files: Object.entries(files).map(([path, content]) => ({ path, content })), editor: 'x', replaceKept })
  return opened
}

/** Saves as an editor does: not in the moment after a file opens, before macOS has started watching its folder. */
const edit = async (file: string, text: string) => {
  await new Promise((resolve) => setTimeout(resolve, 150))
  writeFileSync(file, text)
}

test('what the editor saves is given to the page, and what Lunal writes isn’t', async () => {
  const [file] = await open('a', { 'src/app.ts': 'one' })
  expect(readFileSync(file!, 'utf8')).toBe('one')
  await open('a', { 'src/app.ts': 'two' })
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(saved).toEqual([])
  await edit(file!, 'mine')
  await vi.waitFor(() => expect(saved).toMatchObject([{ taskId: 'a', path: 'src/app.ts', content: 'mine' }]), 3000)
})

test('a version the user kept is only dropped when they say so', async () => {
  const [file] = await open('b', { 'a.ts': 'old' })
  await edit(file!, 'mine')
  await vi.waitFor(() => expect(saved).toHaveLength(1), 3000)
  settleCopy(saved[0]!.key, 'mine', 'kept')

  const files = [{ path: 'a.ts', content: 'the agent’s' }]
  expect(await keptCopies({ taskId: 'b', files })).toEqual(['a.ts'])
  await open('b', { 'a.ts': 'the agent’s' })
  expect(readFileSync(file!, 'utf8')).toBe('mine')

  await open('b', { 'a.ts': 'the agent’s' }, true)
  expect(readFileSync(file!, 'utf8')).toBe('the agent’s')
  expect(await keptCopies({ taskId: 'b', files })).toEqual([])
})

test('files that differ only by case open together, each with its own text', async () => {
  const files = await open('c', { 'README.md': 'upper', 'readme.md': 'lower' })
  expect(files.map((file) => readFileSync(file, 'utf8'))).toEqual(['upper', 'lower'])
  await edit(files[1]!, 'edited')
  await vi.waitFor(() => expect(saved).toMatchObject([{ path: 'readme.md', content: 'edited' }]), 3000)
})

test('an old copy is thrown away at launch, unless it has edits the task doesn’t', async () => {
  const [same, kept] = await open('d', { 'src/lib/same.ts': 'one', 'kept.ts': 'one' })
  await edit(kept!, 'mine')
  await vi.waitFor(() => expect(saved).toHaveLength(1), 3000)
  settleCopy(saved[0]!.key, 'mine', 'kept')

  for (const [key, copy] of Object.entries(copies.get())) void copies.set({ [key]: { ...copy!, openedAt: 0 } })
  await launch()
  expect(existsSync(same!)).toBe(false)
  // Nor its folders: the task may have a file called `src` by now.
  expect(existsSync(join(data, 'copies/d/src'))).toBe(false)
  expect(readFileSync(kept!, 'utf8')).toBe('mine')
  expect(await keptCopies({ taskId: 'd', files: [{ path: 'kept.ts', content: 'two' }] })).toEqual(['kept.ts'])
})

test('a kept version that can’t be replaced is still known as kept', async () => {
  const [file] = await open('e', { 'a.ts': 'old' })
  await edit(file!, 'mine')
  await vi.waitFor(() => expect(saved).toHaveLength(1), 3000)
  settleCopy(saved[0]!.key, 'mine', 'kept')

  chmodSync(file!, 0o400)
  await expect(open('e', { 'a.ts': 'the agent’s' }, true)).rejects.toThrow()
  chmodSync(file!, 0o600)
  expect(await keptCopies({ taskId: 'e', files: [{ path: 'a.ts', content: 'the agent’s' }] })).toEqual(['a.ts'])
})
