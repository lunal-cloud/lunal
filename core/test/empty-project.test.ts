import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { projectFirstCommit, projectInit } from '../src/services/repo-service.ts'
import { restoreProject, snapshotScript } from '../src/services/snapshot-service.ts'
import { taskRepos } from '../src/services/task-service.ts'

/*
 * A task without a GitHub repo works in an empty project, which is nowhere
 * but its sandbox: when the sandbox goes, all of it has to come back from the
 * save. These run the scripts the daemon runs, with real git.
 */

const MARKER = '__LUNAL_SNAPSHOT__'
const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const bash = (cwd: string, script: string, env: Record<string, string> = {}) => {
  const result = spawnSync('bash', ['-c', script], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' })
  expect(result.status, `${script.slice(0, 300)}\n${result.stderr}`).toBe(0)
  return result.stdout.trim()
}
const git = (cwd: string, args: string) => bash(cwd, `git -c user.name=Me -c user.email=me@example.com ${args}`)
const write = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** An empty project as a task gets it, in a home folder of its own. */
const project = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'lunal-project-')))
  folders.push(home)
  const path = join(home, 'workspace', 'project')
  mkdirSync(path, { recursive: true })
  bash(path, ['set -e', ...projectInit, projectFirstCommit].join('\n'))
  return { home, path }
}

/** Saves it, loses the sandbox's copy, and puts it back at the same place. */
const saveAndRestore = ({ home, path }: { home: string; path: string }) => {
  const stdout = bash(
    home,
    snapshotScript([{ fullName: 'project', local: true, path, baseBranch: 'main', branch: 'main', pullRequestUrl: null }]),
    {
      HOME: home,
    },
  )
  const line = stdout.split('\n').find((entry) => entry.startsWith(MARKER))!
  const [dir, , base, snapshotCommit, staged, current] = line.slice(MARKER.length).split(' ')
  folders.push(dir!)
  const before = git(path, 'status --porcelain')
  renameSync(path, `${path}-lost`)
  const repo = {
    fullName: 'project',
    local: true as const,
    baseBranch: 'main',
    baseCommit: '',
    workBranch: 'main',
    snapshotCommit: snapshotCommit!,
    stagedCommit: staged === '-' ? null : staged!,
    currentBranch: current === '-' ? null : current!,
    path,
    pullRequestUrl: null,
    bundle: 'repo-0.bundle',
  }
  bash(home, restoreProject(dir!, repo).join('\n'))
  bash(home, `tar -xzf '${dir}/ignored.tar.gz' -C /`)
  return { base, before, after: git(path, 'status --porcelain') }
}

describe.skipIf(process.platform === 'win32')('empty project', () => {
  test('starts with one commit, nothing in it, and installed folders left out', () => {
    const { path } = project()
    expect(git(path, 'rev-list --count HEAD')).toBe('1')
    expect(git(path, 'symbolic-ref --short HEAD')).toBe('main')
    write(join(path, 'node_modules/left-pad/index.js'), 'x')
    write(join(path, 'app/node_modules/left-pad/index.js'), 'x')
    write(join(path, 'app/index.js'), 'x')
    expect(git(path, 'status --porcelain -uall')).toBe('?? app/index.js')
  })

  test('comes back whole: commits, branches, what was staged, what wasn’t, and its settings', () => {
    const p = project()
    write(join(p.path, 'committed.txt'), 'one\n')
    git(p.path, 'add -A')
    git(p.path, 'commit -qm one')
    git(p.path, 'switch -qc feature')
    write(join(p.path, 'committed.txt'), 'two\n')
    write(join(p.path, 'staged.txt'), 'staged\n')
    git(p.path, 'add staged.txt')
    write(join(p.path, 'new/file.txt'), 'new\n')
    write(join(p.path, '.gitignore'), '.env\n')
    write(join(p.path, '.env'), 'KEY=1\n')
    git(p.path, 'remote add origin https://github.com/me/mine.git')
    const head = git(p.path, 'rev-parse HEAD')

    const { base, before, after } = saveAndRestore(p)
    expect(base).toBe('-')
    expect(after).toBe(before)
    expect(git(p.path, 'rev-parse HEAD')).toBe(head)
    expect(git(p.path, 'symbolic-ref --short HEAD')).toBe('feature')
    expect(git(p.path, "for-each-ref --format='%(refname:short)' refs/heads")).toBe('feature\nmain')
    expect(git(p.path, 'diff --cached --name-only')).toBe('staged.txt')
    expect(readFileSync(join(p.path, 'committed.txt'), 'utf8')).toBe('two\n')
    expect(readFileSync(join(p.path, 'new/file.txt'), 'utf8')).toBe('new\n')
    expect(readFileSync(join(p.path, '.env'), 'utf8')).toBe('KEY=1\n')
    expect(git(p.path, 'remote get-url origin')).toBe('https://github.com/me/mine.git')
  })

  test('comes back with nothing in it', () => {
    const p = project()
    expect(saveAndRestore(p).after).toBe('')
    expect(git(p.path, 'rev-list --count HEAD')).toBe('1')
  })

  test('keeps the git repos inside it, with their history, whether or not they have a commit', () => {
    const p = project()
    const cloned = join(p.path, 'libs', 'cloned repo')
    mkdirSync(cloned, { recursive: true })
    git(cloned, 'init -q -b main')
    write(join(cloned, 'readme.md'), 'hello\n')
    git(cloned, 'add -A')
    git(cloned, 'commit -qm first')
    write(join(cloned, 'readme.md'), 'changed\n')
    const started = join(p.path, 'my-app')
    mkdirSync(started)
    git(started, 'init -q -b main')
    write(join(started, 'package.json'), '{}\n')
    write(join(started, 'node_modules/x/index.js'), 'x')
    write(join(p.path, 'notes.md'), 'mine\n')

    const { before, after } = saveAndRestore(p)
    expect(after).toBe(before)
    expect(git(cloned, 'log --format=%s')).toBe('first')
    expect(git(cloned, 'status --porcelain')).toBe('M readme.md')
    expect(readFileSync(join(cloned, 'readme.md'), 'utf8')).toBe('changed\n')
    expect(readFileSync(join(started, 'package.json'), 'utf8')).toBe('{}\n')
    expect(git(started, 'status --porcelain')).toContain('package.json')
    expect(existsSync(join(started, 'node_modules'))).toBe(false)
    expect(readFileSync(join(p.path, 'notes.md'), 'utf8')).toBe('mine\n')
  })

  test('is still saved when its git was started over, or removed', () => {
    for (const lose of ['rm -rf .git && git init -q -b trunk && git add kept.txt', 'rm -rf .git']) {
      const p = project()
      write(join(p.path, 'kept.txt'), 'kept\n')
      bash(p.path, lose)
      saveAndRestore(p)
      expect(readFileSync(join(p.path, 'kept.txt'), 'utf8'), lose).toBe('kept\n')
    }
  })

  test('restores symbolic links in a nested repo without copying their targets', () => {
    const p = project()
    const app = join(p.path, 'my app')
    mkdirSync(app)
    git(app, 'init -q -b main')
    write(join(app, 'file.txt'), 'original')
    symlinkSync('file.txt', join(app, 'current'))
    git(app, 'add -A')
    git(app, 'commit -qm first')
    const dangling = ['broken', 'line\nbreak', 'literal\\tname']
    for (const name of dangling) symlinkSync('missing.txt', join(app, name))
    write(join(app, 'node_modules/pkg/index.js'), 'rebuilt')
    symlinkSync('node_modules/pkg', join(app, 'package'))
    symlinkSync('../current', join(app, 'node_modules/ignored'))

    saveAndRestore(p)

    expect(readlinkSync(join(app, 'current'))).toBe('file.txt')
    for (const name of dangling) expect(readlinkSync(join(app, name))).toBe('missing.txt')
    expect(readlinkSync(join(app, 'package'))).toBe('node_modules/pkg')
    expect(existsSync(join(app, 'node_modules'))).toBe(false)
    expect(git(app, 'diff --name-only')).toBe('')
  })

  test('a first commit leaves what’s staged staged', () => {
    const { path } = project()
    bash(path, 'rm -rf .git && git init -q -b main')
    write(join(path, 'a.txt'), 'a\n')
    git(path, 'add a.txt')
    bash(path, projectFirstCommit)
    expect(git(path, 'diff --cached --name-only')).toBe('a.txt')
  })
})

describe('a task’s repos', () => {
  test('none for an empty project, the one by its name for tasks from before there could be several', () => {
    expect(taskRepos({ repos: [], repoFullName: '', baseBranch: null })).toEqual([])
    expect(taskRepos({ repos: null, repoFullName: 'me/app', baseBranch: 'main' })).toEqual([{ fullName: 'me/app', baseBranch: 'main' }])
    expect(taskRepos({ repos: [{ fullName: 'me/a', baseBranch: null }], repoFullName: 'me/a', baseBranch: null })).toHaveLength(1)
  })
})
