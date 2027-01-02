import { api, SLOW } from '../api/client.js'
import type { FileContent, FileEntry, SearchResult } from '../api/types.js'
import { data, filesChanged } from '../data.js'
import { highlight, languageOf } from '../tui/code.js'
import { chord, type Key } from '../tui/keys.js'
import { markdown } from '../tui/markdown.js'
import { blue, bold, dim, green, red, spin, yellow } from '../tui/style.js'
import type { Frame } from '../tui/terminal.js'
import { clean, clip, oneLine } from '../tui/text.js'
import { header, type App, type View } from './app.js'
import { Page } from './page.js'
import { edit } from './system.js'

const sizeText = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
const parent = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name)

/** Opens a file in their editor and saves what they changed. */
export const editFile = (app: App, taskId: string, path: string, then?: () => void) =>
  app.attempt(async () => {
    const file = await api.get<FileContent>(`/tasks/${taskId}/files/content`, { path }, 60_000)
    if (file.kind !== 'text' || file.content === null)
      throw new Error(file.tooLarge ? 'That file is too large to edit here.' : 'That isn’t a text file.')
    const after = await edit(app.terminal, path, file.content)
    if (after === null) return app.say('Nothing was changed')
    const save = () => api.put(`/tasks/${taskId}/files/content`, { path, content: after }, 60_000)
    // The agent may have been at it too: theirs isn't written over without asking.
    const now = await api.get<FileContent>(`/tasks/${taskId}/files/content`, { path }, 60_000).catch(() => null)
    const done = () => {
      filesChanged(taskId)
      app.say(`Saved ${path}`, 'ok')
      then?.()
    }
    if (now?.content !== file.content)
      return app.confirm({
        title: 'Save over the newer version?',
        text: `${path} changed in the sandbox while you were editing it.`,
        action: 'Save mine',
        danger: true,
        onConfirm: async () => {
          await save()
          done()
        },
      })
    await save()
    done()
  })

/** One file, to read. */
export class FileView implements View {
  title: string
  private file: FileContent | null = null
  private error: string | null = null
  private top = 0
  private room = 0
  private lines: string[] = []
  private key_ = ''
  private raw = false

  constructor(
    private readonly app: App,
    private readonly id: string,
    readonly path: string,
    private line = 0,
  ) {
    this.title = path
    void this.load()
  }

  private async load() {
    try {
      this.file = await api.get<FileContent>(`/tasks/${this.id}/files/content`, { path: this.path }, 60_000)
      this.key_ = ''
    } catch (error) {
      this.error = (error as Error).message
    }
    this.app.draw()
  }

  private get prose() {
    return /\.(md|mdx|markdown)$/i.test(this.path)
  }

  render(columns: number, rows: number): Frame {
    this.room = rows - 2
    const { file } = this
    const key = `${columns} ${this.raw}`
    if (file && this.key_ !== key) {
      this.key_ = key
      const language = languageOf(this.path)
      if (file.kind !== 'text' || file.content === null)
        this.lines = [
          dim(
            file.tooLarge
              ? 'This file is too large to show here.'
              : `A ${file.kind === 'binary' ? 'binary file' : file.kind} of ${sizeText(file.size)}: open the thread in the web app to see it (/web).`,
          ),
        ]
      else if (this.prose && !this.raw && !this.line) this.lines = markdown(file.content, Math.min(columns - 6, 100))
      else {
        const source = clean(file.content).split('\n')
        const digits = String(source.length).length
        this.lines = source.map(
          (line, i) =>
            `${i + 1 === this.line ? yellow(String(i + 1).padStart(digits)) : dim(String(i + 1).padStart(digits))}  ${highlight(line, language)}`,
        )
      }
      if (this.line) this.top = Math.max(0, this.line - Math.floor(this.room / 3))
    }
    this.top = Math.max(0, Math.min(this.top, this.lines.length - this.room))
    const body = this.error ? [red(this.error)] : !file ? [`${spin()} ${dim('Opening')}`] : this.lines.slice(this.top, this.top + this.room)
    const at = this.lines.length > this.room ? dim(`${Math.round(((this.top + this.room) / this.lines.length) * 100)}%`) : ''
    return { lines: [header(bold(this.path), at, columns), '', ...body.map((line) => `  ${clip(line, columns - 3)}`)] }
  }

  hints(): [string, string][] {
    return [
      ['e', 'edit'],
      ['/', 'go to line'],
      ...(this.prose ? ([['m', this.raw ? 'as a page' : 'as text']] as [string, string][]) : []),
      ['y', 'copy'],
      ['esc', 'back'],
    ]
  }

  key(event: Key) {
    const scroll = (by: number) => {
      this.top += by
      return true
    }
    switch (chord(event)) {
      case 'up':
      case 'k':
        return scroll(-1)
      case 'down':
      case 'j':
        return scroll(1)
      case 'pageup':
        return scroll(-this.room)
      case 'pagedown':
      case 'space':
        return scroll(this.room)
      case 'home':
        this.top = 0
        return true
      case 'end':
        return scroll(this.lines.length)
      case 'e':
        void editFile(this.app, this.id, this.path, () => void this.load())
        return true
      case 'm':
        this.raw = !this.raw
        return true
      case 'y':
        if (this.file?.content) this.app.copy(this.file.content, 'File')
        return true
      case '/':
        this.app.ask('Go to line', {
          action: 'Go',
          onSubmit: (typed) => {
            this.line = Number(typed) || 0
            this.raw = true
            this.key_ = ''
          },
        })
        return true
    }
    return false
  }

  mouse(action: 'press' | 'up' | 'down') {
    if (action !== 'press') this.top += action === 'up' ? -3 : 3
  }
}

/** Finds a file by its name. */
export const quickOpen = (app: App, taskId: string) => {
  let query = ''
  app.pick({
    title: 'Open a file',
    placeholder: 'Part of its name',
    onQuery: (typed) => (query = typed.toLowerCase()),
    empty: 'No file by that name.',
    items: () => {
      const paths = data.fileIndex(taskId).get()?.paths
      if (!paths) return [{ label: 'Reading the files…', off: true, run: () => {} }]
      const name = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase()
      return paths
        .filter((path) => path.toLowerCase().includes(query))
        .sort((a, b) => Number(!name(a).startsWith(query)) - Number(!name(b).startsWith(query)) || a.length - b.length)
        .slice(0, 100)
        .map((path) => ({ label: path, run: () => app.open(new FileView(app, taskId, path)) }))
    },
  })
}

/** Searches what's in the files. */
const searchFiles = (app: App, taskId: string) =>
  app.ask('Search the files', {
    action: 'Search',
    onSubmit: async (query) => {
      const found = await api.get<SearchResult>(`/tasks/${taskId}/files/search`, { query }, 60_000)
      const rows = found.files.flatMap((file) =>
        file.matches.map((match) => ({
          section: file.path,
          label: `${dim(String(match.line).padStart(5))}  ${clean(match.text).trim()}`,
          run: () => app.open(new FileView(app, taskId, file.path, match.line)),
        })),
      )
      app.open(
        new Page({
          title: `“${query}”`,
          full: true,
          right: () => dim(`${found.count}${found.truncated ? '+' : ''} found`),
          rows: () => rows,
          empty: () => 'Nothing has that in it.',
          hints: () => [
            ['enter', 'open'],
            ['R', 'replace all'],
            ['esc', 'back'],
          ],
          keys: {
            R: () =>
              app.ask('Replace with', {
                text: `Every “${query}” in these files.`,
                action: 'Replace',
                required: false,
                onSubmit: async (replacement) => {
                  await api.post(`/tasks/${taskId}/files/replace`, { query, replace: replacement }, 60_000)
                  filesChanged(taskId)
                  app.back()
                  app.say('Replaced', 'ok')
                },
              }),
          },
        }),
      )
    },
  })

const STATUS: Record<string, (text: string) => string> = { M: yellow, A: green, '?': green, D: red, U: red, R: blue }

/** The task's files, a folder at a time. */
export class FilesView extends Page {
  constructor(
    private readonly app: App,
    readonly id: string,
    private path = '',
  ) {
    super({
      title: 'Files',
      full: true,
      right: () => dim(`/${this.path}`),
      rows: () => this.entries(),
      empty: () => {
        const query = data.folder(`${id} ${this.path}`)
        return query.error ?? (query.waking ? 'Waking the sandbox…' : query.data ? 'An empty folder.' : 'Reading the folder…')
      },
      hints: () => [
        ['enter', 'open'],
        ['←', 'up'],
        ['e', 'edit'],
        ['/', 'find'],
        ['s', 'search'],
        ['n', 'new'],
        ['r', 'rename'],
        ['d', 'delete'],
        ['esc', 'back'],
      ],
      keys: {
        left: () => this.goUp(),
        backspace: () => this.goUp(),
        h: () => this.goUp(),
        '/': () => quickOpen(app, id),
        'ctrl+p': () => quickOpen(app, id),
        s: () => searchFiles(app, id),
        n: () =>
          app.ask('New file or folder', {
            placeholder: 'notes.md, or docs/ for a folder',
            action: 'Create',
            onSubmit: async (name) => {
              const folder = name.endsWith('/')
              const made = join(this.path, name.replace(/\/+$/, ''))
              await api.post(`/tasks/${id}/files/create`, { path: made, kind: folder ? 'dir' : 'file' }, 60_000)
              filesChanged(id)
            },
          }),
        R: () => filesChanged(id),
      },
    })
  }

  private goUp() {
    if (!this.path) return void this.app.back()
    const from = this.path
    this.path = parent(from)
    const rows = this.entries()
    this.at = Math.max(
      0,
      rows.findIndex((row) => row.id === from),
    )
  }

  private entries() {
    const listing = data.folder(`${this.id} ${this.path}`).get()
    if (!listing) return []
    const changed = new Map(listing.changed.map((change) => [change.path, change.status.trim()[0] ?? 'M']))
    const inFolder = (path: string) => listing.changed.some((change) => change.path.startsWith(`${path}/`))
    return listing.entries.map((entry: FileEntry) => {
      const folder = entry.type === 'dir'
      const status = changed.get(entry.path)
      const paint = status ? (STATUS[status] ?? yellow) : folder && inFolder(entry.path) ? yellow : folder ? blue : (text: string) => text
      const open = () => {
        if (!folder) return this.app.open(new FileView(this.app, this.id, entry.path))
        this.path = entry.path
        this.at = 0
      }
      return {
        id: entry.path,
        label: paint(`${folder ? '▸ ' : '  '}${oneLine(entry.name)}${folder ? '/' : ''}`),
        value: [status === '?' ? 'new' : status, folder ? '' : sizeText(entry.size)].filter(Boolean).join('  '),
        run: open,
        keys: {
          right: open,
          l: open,
          e: () => void (folder ? open() : editFile(this.app, this.id, entry.path)),
          y: () => this.app.copy(entry.path, 'Path'),
          r: () =>
            this.app.ask('Rename', {
              value: entry.name,
              onSubmit: async (name) => {
                await api.post(`/tasks/${this.id}/files/rename`, { from: entry.path, to: join(this.path, name) }, 60_000)
                filesChanged(this.id)
              },
            }),
          d: () =>
            this.app.confirm({
              title: `Delete ${oneLine(entry.name)}?`,
              text: folder ? 'The folder and everything in it go.' : undefined,
              action: 'Delete',
              danger: true,
              onConfirm: async () => {
                await api.post(`/tasks/${this.id}/files/delete`, { paths: [entry.path] }, SLOW)
                filesChanged(this.id)
              },
            }),
        },
      }
    })
  }
}
