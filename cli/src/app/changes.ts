import { api, messageOf, SLOW } from '../api/client.js'
import type { Change, FileContent, GitRepo } from '../api/types.js'
import { data, filesChanged } from '../data.js'
import { diffCount, diffRows, diffTexts, languageOf, type DiffLine } from '../tui/code.js'
import { chord, type Key } from '../tui/keys.js'
import { blue, bold, dim, green, red, selected, spin, yellow } from '../tui/style.js'
import type { Frame } from '../tui/terminal.js'
import { between, clip, fit, oneLine } from '../tui/text.js'
import { age, header, type App, type View } from './app.js'
import { editFile, FileView } from './files.js'
import type { PickItem } from './overlays.js'

interface Entry {
  repo: GitRepo
  path: string
  status: string
  staged: boolean
}
type Version = { exists: boolean; content: string | null; binary: boolean; tooLarge: boolean }

const NAMES: Record<string, string> = {
  M: 'edited',
  A: 'new',
  D: 'deleted',
  R: 'renamed',
  U: 'conflict',
  '?': 'new',
  C: 'copied',
  T: 'changed',
}
const COLORS: Record<string, (text: string) => string> = { A: green, '?': green, D: red, U: red, R: blue }

/** What changed in a task's repos: read it, stage it, commit it, push it. */
export class ChangesView implements View {
  title = 'Changes'
  private at = 0
  private top = 0
  private diffTop = 0
  private entries: Entry[] = []
  private lineEntries: number[] = []
  private diffs = new Map<string, DiffLine[] | string>()
  private busy: string | null = null
  private listWidth = 0
  private room = 0
  private wanted = ''
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly app: App,
    private readonly id: string,
  ) {
    filesChanged(id)
  }

  private get git() {
    return data.git(this.id)
  }

  /** The repo at the cursor, or the first. */
  private get repo() {
    return this.entries[this.at]?.repo ?? this.git.data?.repos[0]
  }

  /** Staged first, then the rest, repo by repo. */
  private read() {
    const repos = this.git.get()?.repos ?? []
    const changed = data.folder(`${this.id} `).get()?.changed ?? []
    const repoOf = (change: Change) =>
      repos.filter((repo) => !repo.folder || change.path.startsWith(`${repo.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0]
    const out: Entry[] = []
    for (const repo of repos) {
      const own = changed.filter((change) => repoOf(change) === repo)
      for (const staged of [true, false])
        for (const { path, status } of own) {
          const letters = status.padEnd(2)
          const conflict = letters.includes('U') || letters === 'AA' || letters === 'DD'
          const letter = conflict ? 'U' : letters[staged ? 0 : 1]!
          if (letter === ' ' || (staged && (letter === '?' || conflict))) continue
          out.push({ repo, path, status: letter, staged })
        }
    }
    return out
  }

  private key_(entry: Entry) {
    return `${entry.staged} ${entry.path}`
  }

  /** Reads the change under the cursor, once the cursor has rested on it. */
  private want(entry: Entry) {
    const key = this.key_(entry)
    if (this.diffs.has(key) || this.wanted === key) return
    this.wanted = key
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(async () => {
      try {
        const version = (ref: 'HEAD' | 'index') => api.get<Version>(`/tasks/${this.id}/git/file`, { path: entry.path, ref }, 60_000)
        const now = (): Promise<Version> =>
          entry.status === 'D'
            ? Promise.resolve({ exists: false, content: null, binary: false, tooLarge: false })
            : api
                .get<FileContent>(`/tasks/${this.id}/files/content`, { path: entry.path }, 60_000)
                .then((file) => ({ exists: true, content: file.content, binary: file.kind !== 'text', tooLarge: file.tooLarge }))
        const [before, after] = await Promise.all(entry.staged ? [version('HEAD'), version('index')] : [version('index'), now()])
        if (before.binary || after.binary) this.diffs.set(key, 'Not a text file.')
        else if (before.tooLarge || after.tooLarge) this.diffs.set(key, 'Too large to show here.')
        else this.diffs.set(key, diffTexts(before.content ?? '', after.content ?? ''))
      } catch (error) {
        this.diffs.set(key, messageOf(error))
      }
      if (this.wanted === key) this.wanted = ''
      this.app.draw()
    }, 120)
  }

  render(columns: number, rows: number, focused: boolean): Frame {
    this.entries = this.read()
    this.at = Math.max(0, Math.min(this.at, this.entries.length - 1))
    const entry = this.entries[this.at]
    const { repo } = this
    const ahead = repo
      ? [
          repo.ahead ? `↑${repo.ahead}` : '',
          repo.behind ? `↓${repo.behind}` : '',
          repo.upstream ? '' : 'not pushed yet',
          repo.inProgress ? yellow(`${repo.inProgress} in progress`) : '',
        ]
          .filter(Boolean)
          .join(' ')
      : ''
    const head = header(bold('Changes'), this.busy ? `${spin()} ${dim(this.busy)}` : repo ? dim(`⎇ ${repo.branch} ${ahead}`) : '', columns)
    if (!entry) {
      const loading = !this.git.data || !data.folder(`${this.id} `).data
      const error = this.git.error ?? data.folder(`${this.id} `).error
      const text = error
        ? red(error)
        : this.git.waking
          ? `${spin()} ${dim('Waking the sandbox')}`
          : loading
            ? `${spin()} ${dim('Reading what changed')}`
            : this.git.data?.repos.length
              ? dim('Nothing has changed since the last commit.')
              : dim('There’s no repo in this sandbox.')
      const commits = repo?.commits.slice(0, rows - 8) ?? []
      return {
        lines: [
          head,
          '',
          `  ${text}`,
          '',
          ...(commits.length
            ? [
                dim('  Commits'),
                ...commits.map((commit) =>
                  between(
                    `  ${yellow(commit.short)} ${oneLine(commit.subject)}`,
                    dim(`${oneLine(commit.author)} ${age(new Date(commit.time < 1e12 ? commit.time * 1000 : commit.time).toISOString())} `),
                    columns,
                  ),
                ),
              ]
            : []),
        ],
      }
    }

    // Side by side when there's room, else the list over the change.
    const beside = columns >= 90
    const wide = beside ? Math.min(44, Math.floor(columns * 0.36)) : columns
    this.listWidth = beside ? wide : 0
    const list: { text: string; entry: number }[] = []
    let heading = ''
    const many = (this.git.data?.repos.length ?? 0) > 1
    this.entries.forEach((one, index) => {
      const title = `${many ? `${one.repo.fullName.split('/').pop()} · ` : ''}${one.staged ? 'Staged' : 'Changes'}`
      if (title !== heading) {
        if (list.length) list.push({ text: '', entry: -1 })
        list.push({ text: dim(` ${title}`), entry: -1 })
        heading = title
      }
      const name = one.path.slice(one.path.lastIndexOf('/') + 1)
      const folder = one.path.slice(0, Math.max(0, one.path.length - name.length - 1))
      const color = COLORS[one.status] ?? yellow
      const line = between(` ${color(one.status === '?' ? 'A' : one.status)} ${oneLine(name)} ${dim(oneLine(folder))}`, '', wide)
      list.push({ text: focused && index === this.at ? selected(line) : line, entry: index })
    })
    const room = beside ? rows - 2 : Math.min(list.length, Math.max(4, Math.floor(rows / 3)))
    const line = list.findIndex((one) => one.entry === this.at)
    if (line <= this.top + 1) this.top = Math.max(0, line - 1)
    if (line >= this.top + room) this.top = line - room + 1
    this.top = Math.max(0, Math.min(this.top, list.length - room))
    const visible = list.slice(this.top, this.top + room)
    this.lineEntries = [-1, -1, ...visible.map((one) => one.entry)]

    this.want(entry)
    const diff = this.diffs.get(this.key_(entry))
    const across = beside ? columns - wide - 2 : columns - 2
    this.room = beside ? rows - 4 : rows - room - 5
    const all = !diff
      ? [`${spin()} ${dim('Reading')}`]
      : typeof diff === 'string'
        ? [dim(diff)]
        : diff.length
          ? diffRows(diff, languageOf(entry.path), across)
          : [dim('Only its mode or name changed.')]
    this.diffTop = Math.max(0, Math.min(this.diffTop, all.length - this.room))
    const title = between(
      `${bold(oneLine(entry.path))} ${dim(NAMES[entry.status] ?? '')}`,
      Array.isArray(diff) ? diffCount(diff) : '',
      across,
    )
    const pane = [title, '', ...all.slice(this.diffTop, this.diffTop + this.room)]
    if (!beside)
      return { lines: [head, '', ...visible.map((one) => one.text), dim('─'.repeat(columns)), ...pane.map((text) => ` ${text}`)] }
    return {
      lines: [
        head,
        '',
        ...Array.from({ length: rows - 2 }, (_, i) => `${fit(visible[i]?.text ?? '', wide)}${dim('│')} ${clip(pane[i] ?? '', across)}`),
      ],
    }
  }

  hints(): [string, string][] {
    return [
      ['space', 'stage'],
      ['c', 'commit'],
      ['P', 'push'],
      ['x', 'discard'],
      ['p', 'pull request'],
      ['g', 'git menu'],
      ['ctrl+d/u', 'scroll'],
      ['esc', 'back'],
    ]
  }

  private async run(what: string, work: () => Promise<unknown>, done?: string) {
    if (this.busy) return
    this.busy = what
    this.app.draw()
    const before = Date.now()
    const ok = await this.app.attempt(async () => {
      const result = (await work()) as { output?: string } | undefined
      return { output: result?.output ?? '' }
    })
    this.busy = null
    this.diffs.clear()
    filesChanged(this.id)
    void data.task(this.id).again()
    if (ok && done) this.app.say(done, 'ok')
    return ok && Date.now() >= before
  }

  private operate(op: Record<string, unknown>, what: string, done: string) {
    const { repo } = this
    if (!repo) return Promise.resolve(undefined)
    return this.run(what, () => api.post(`/tasks/${this.id}/git/run`, { repo: repo.fullName, operation: op }, SLOW), done)
  }

  private stage(entries: Entry[]) {
    const first = entries[0]
    if (!first) return
    const stage = !first.staged
    void this.run(stage ? 'Staging' : 'Unstaging', () =>
      api.post(`/tasks/${this.id}/git/stage`, { repo: first.repo.fullName, paths: entries.map((entry) => entry.path), stage }, 60_000),
    )
  }

  private discard() {
    const entry = this.entries[this.at]
    if (!entry) return
    if (entry.staged) return this.app.say('It’s staged: unstage it first (space).')
    this.app.confirm({
      title: entry.status === '?' ? 'Delete this new file?' : 'Discard this change?',
      text: `${entry.path} goes back to how it was. This can’t be undone.`,
      action: entry.status === '?' ? 'Delete' : 'Discard',
      danger: true,
      onConfirm: () =>
        void this.run(
          'Discarding',
          () => api.post(`/tasks/${this.id}/git/discard`, { repo: entry.repo.fullName, paths: [entry.path] }, 60_000),
          'Discarded',
        ),
    })
  }

  private commit(amend = false) {
    const { repo } = this
    if (!repo) return
    const staged = this.entries.filter((entry) => entry.repo === repo && entry.staged).length
    const all = this.entries.filter((entry) => entry.repo === repo).length
    if (!all && !amend) return this.app.say('There’s nothing to commit.')
    this.app.form({
      title: amend ? 'Amend the last commit' : 'Commit',
      text: staged
        ? `${staged} staged ${staged === 1 ? 'file' : 'files'}, on ${repo.branch}.`
        : `${all} changed ${all === 1 ? 'file' : 'files'}, on ${repo.branch}.`,
      action: 'Commit',
      fields: [
        { key: 'message', label: 'Message', required: !amend, value: amend ? repo.commits[0]?.subject : '', placeholder: 'What changed' },
        {
          key: 'then',
          label: 'Then',
          options: [
            { value: 'none', label: 'Only commit' },
            { value: 'push', label: 'Commit and push' },
            { value: 'sync', label: 'Commit, pull and push' },
          ],
        },
      ],
      onSubmit: async ({ message, then }) => {
        await api.post(`/tasks/${this.id}/git/run`, { repo: repo.fullName, operation: { op: 'commit', message, amend, then } }, SLOW)
        this.diffs.clear()
        filesChanged(this.id)
        void data.task(this.id).again()
        this.app.say(then === 'none' ? 'Committed' : 'Committed and pushed', 'ok')
      },
    })
  }

  private async pullRequest() {
    const { repo } = this
    const task = data.task(this.id).data
    const own = task?.sandbox?.repos.find((one) => one.fullName === repo?.fullName)
    if (!repo) return
    if (own?.pullRequestUrl) return this.app.browse(own.pullRequestUrl, 'Opened the pull request')
    if (!repo.upstream || repo.ahead) {
      if (!(await this.operate({ op: 'push' }, 'Pushing', 'Pushed'))) return
    }
    const base = own?.baseBranch ?? 'main'
    if (base === repo.branch) return this.app.say(`This is ${base} itself: make a branch first (g).`)
    const name = (branch: string) => branch.split('/').map(encodeURIComponent).join('/')
    await this.app.browse(
      `https://github.com/${repo.fullName}/compare/${name(base)}...${name(repo.branch)}?expand=1`,
      'Finish the pull request in your browser',
    )
  }

  commands(): PickItem[] {
    const { repo } = this
    if (!repo) return []
    const named =
      (
        title: string,
        op: (value: string) => Record<string, unknown>,
        done: string,
        options: { value?: string; placeholder?: string } = {},
      ) =>
      () =>
        this.app.ask(title, { ...options, action: 'Go', onSubmit: (value) => void this.operate(op(value), title, done) })
    const choose = (title: string, list: string[], then: (one: string) => void) => () =>
      this.app.pick({ title, items: () => list.map((one) => ({ label: one, current: one === repo.branch, run: () => then(one) })) })
    const sure =
      (title: string, text: string, op: Record<string, unknown>, done: string, action = 'Go ahead') =>
      () =>
        this.app.confirm({ title, text, action, danger: true, onConfirm: () => void this.operate(op, title, done) })
    const others = repo.branches.filter((branch) => branch !== repo.branch)
    const section = `Git · ${repo.fullName}`
    const items: [string, string | undefined, () => void][] = [
      ['Commit…', undefined, () => this.commit()],
      ['Amend the last commit…', undefined, () => this.commit(true)],
      [
        'Undo the last commit',
        'its changes stay, staged',
        () => void this.operate({ op: 'undoCommit' }, 'Undoing', 'Undone: its changes are staged'),
      ],
      ['Push', repo.ahead ? `${repo.ahead} ahead` : undefined, () => void this.operate({ op: 'push' }, 'Pushing', 'Pushed')],
      [
        'Push over what’s there',
        'force, with lease',
        sure(
          'Force push?',
          `What’s on GitHub for ${repo.branch} is replaced by what’s here.`,
          { op: 'push', force: true },
          'Pushed',
          'Force push',
        ),
      ],
      ['Pull', repo.behind ? `${repo.behind} behind` : undefined, () => void this.operate({ op: 'pull' }, 'Pulling', 'Pulled')],
      ['Pull with rebase', undefined, () => void this.operate({ op: 'pull', rebase: true }, 'Pulling', 'Pulled')],
      ['Sync', 'pull, then push', () => void this.operate({ op: 'sync' }, 'Syncing', 'Synced')],
      ['Fetch', undefined, () => void this.operate({ op: 'fetch' }, 'Fetching', 'Fetched')],
      ['Open a pull request', undefined, () => void this.pullRequest()],
      [
        'Switch branch…',
        repo.branch,
        choose(
          'Switch to',
          [...repo.branches, ...repo.remoteBranches],
          (ref) => void this.operate({ op: 'checkout', ref }, 'Switching', `On ${ref}`),
        ),
      ],
      ['New branch…', undefined, named('New branch', (name) => ({ op: 'createBranch', name }), 'Branch made')],
      [
        'Rename this branch…',
        undefined,
        named('Rename the branch', (name) => ({ op: 'renameBranch', name }), 'Renamed', { value: repo.branch }),
      ],
      [
        'Delete a branch…',
        undefined,
        choose('Delete which branch?', others, (name) =>
          sure(
            `Delete ${name}?`,
            'Commits that are only on it go with it.',
            { op: 'deleteBranch', name, force: true },
            'Deleted',
            'Delete',
          )(),
        ),
      ],
      [
        'Merge a branch in…',
        undefined,
        choose(
          `Merge into ${repo.branch}`,
          [...others, ...repo.remoteBranches],
          (ref) => void this.operate({ op: 'merge', ref }, 'Merging', 'Merged'),
        ),
      ],
      [
        'Rebase onto…',
        undefined,
        choose(
          `Rebase ${repo.branch} onto`,
          [...others, ...repo.remoteBranches],
          (ref) => void this.operate({ op: 'rebase', ref }, 'Rebasing', 'Rebased'),
        ),
      ],
      ...(repo.inProgress
        ? ([[`Abort the ${repo.inProgress}`, undefined, () => void this.operate({ op: 'abort' }, 'Aborting', 'Aborted')]] as [
            string,
            undefined,
            () => void,
          ][])
        : []),
      ['Stage everything', undefined, () => void this.operate({ op: 'stageAll' }, 'Staging', 'Staged')],
      ['Unstage everything', undefined, () => void this.operate({ op: 'unstageAll' }, 'Unstaging', 'Unstaged')],
      [
        'Discard everything',
        undefined,
        sure(
          'Discard every change?',
          'Every file goes back to the last commit, and new files are deleted. This can’t be undone.',
          { op: 'discardAll' },
          'Discarded',
          'Discard all',
        ),
      ],
      ['Stash the changes', undefined, () => void this.operate({ op: 'stash' }, 'Stashing', 'Stashed')],
      ...(repo.stashes.length
        ? ([
            [
              'Bring a stash back…',
              `${repo.stashes.length}`,
              () =>
                this.app.pick({
                  title: 'Bring back',
                  items: () =>
                    repo.stashes.map((label, index) => ({
                      label,
                      run: () => void this.operate({ op: 'stashApply', index, pop: true }, 'Applying', 'Back'),
                    })),
                }),
            ],
            [
              'Drop a stash…',
              undefined,
              () =>
                this.app.pick({
                  title: 'Drop',
                  items: () =>
                    repo.stashes.map((label, index) => ({
                      label,
                      run: () => sure('Drop this stash?', label, { op: 'stashDrop', index }, 'Dropped', 'Drop')(),
                    })),
                }),
            ],
          ] as [string, string | undefined, () => void][])
        : []),
      ['New tag…', undefined, named('New tag', (name) => ({ op: 'createTag', name }), 'Tagged')],
      ...(repo.tags.length
        ? ([
            [
              'Delete a tag…',
              undefined,
              choose('Delete which tag?', repo.tags, (name) => void this.operate({ op: 'deleteTag', name }, 'Deleting', 'Deleted')),
            ],
            ['Push the tags', undefined, () => void this.operate({ op: 'pushTags' }, 'Pushing', 'Pushed')],
          ] as [string, undefined, () => void][])
        : []),
      [
        'Add a remote…',
        undefined,
        () =>
          this.app.form({
            title: 'Add a remote',
            action: 'Add',
            fields: [
              { key: 'name', label: 'Name', required: true },
              { key: 'url', label: 'URL', required: true },
            ],
            onSubmit: ({ name, url }) => void this.operate({ op: 'addRemote', name, url }, 'Adding', 'Added'),
          }),
      ],
      ...(repo.remotes.length
        ? ([
            [
              'Remove a remote…',
              undefined,
              choose(
                'Remove which remote?',
                repo.remotes,
                (name) => void this.operate({ op: 'removeRemote', name }, 'Removing', 'Removed'),
              ),
            ],
          ] as [string, undefined, () => void][])
        : []),
      [
        'Commits',
        undefined,
        () =>
          this.app.read(`Commits on ${repo.branch}`, (columns) =>
            repo.commits.flatMap((commit) => [
              clip(`${yellow(commit.short)} ${oneLine(commit.subject)}`, columns),
              dim(clip(`        ${oneLine(commit.author)}${commit.refs.length ? ` · ${commit.refs.join(', ')}` : ''}`, columns)),
            ]),
          ),
      ],
    ]
    return items.map(([label, hint, run]) => ({ label, hint, section, run }))
  }

  key(event: Key): boolean {
    const entry = this.entries[this.at]
    const move = (by: number) => {
      this.at = Math.max(0, Math.min(this.entries.length - 1, this.at + by))
      this.diffTop = 0
      return true
    }
    switch (chord(event)) {
      case 'up':
      case 'k':
        return move(-1)
      case 'down':
      case 'j':
        return move(1)
      case 'pagedown':
      case 'ctrl+d':
        this.diffTop += Math.max(1, this.room - 3)
        return true
      case 'pageup':
      case 'ctrl+u':
        this.diffTop -= Math.max(1, this.room - 3)
        return true
      case 'space':
      case 's':
        if (entry) this.stage([entry])
        return true
      case 'a':
        void this.operate({ op: this.entries.some((one) => !one.staged) ? 'stageAll' : 'unstageAll' }, 'Staging', '')
        return true
      case 'c':
        this.commit()
        return true
      case 'P':
      case 'shift+p':
        void this.operate({ op: 'push' }, 'Pushing', 'Pushed')
        return true
      case 'p':
        void this.pullRequest()
        return true
      case 'x':
      case 'd':
        this.discard()
        return true
      case 'e':
        if (entry && entry.status !== 'D') void editFile(this.app, this.id, entry.path, () => this.diffs.clear())
        return true
      case 'enter':
        if (entry && entry.status !== 'D') this.app.open(new FileView(this.app, this.id, entry.path))
        return true
      case 'g':
        this.app.pick({ title: 'Git', items: () => this.commands() })
        return true
      case 'r':
        this.diffs.clear()
        filesChanged(this.id)
        return true
    }
    return false
  }

  mouse(action: 'press' | 'up' | 'down', x: number, y: number) {
    if (action !== 'press') {
      const by = action === 'up' ? -3 : 3
      if (this.listWidth && x < this.listWidth) this.at = Math.max(0, Math.min(this.entries.length - 1, this.at + Math.sign(by)))
      else this.diffTop += by
      return
    }
    const index = (this.listWidth && x >= this.listWidth ? undefined : this.lineEntries[y]) ?? -1
    if (index >= 0) {
      this.at = index
      this.diffTop = 0
    }
  }
}
