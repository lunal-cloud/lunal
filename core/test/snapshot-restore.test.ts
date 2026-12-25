import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { checkout, legacyCheckout, snapshotScript } from '../src/services/snapshot-service.ts'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const git = (cwd: string, args: string[], env = process.env) => {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

/** A repo with a base ref, one staged change and one unstaged one. */
const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'lunal-snapshot-'))
  folders.push(root)
  const path = join(root, 'repo')
  spawnSync('mkdir', [path])
  git(path, ['init', '-q', '-b', 'main'])
  git(path, ['config', 'user.email', 'test@example.com'])
  git(path, ['config', 'user.name', 'Test'])
  writeFileSync(join(path, 'base.txt'), 'base\n')
  git(path, ['add', '-A'])
  git(path, ['commit', '-q', '-m', 'base'])
  git(path, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  writeFileSync(join(path, 'staged.txt'), 'staged\n')
  git(path, ['add', 'staged.txt'])
  writeFileSync(join(path, 'unstaged.txt'), 'unstaged\n')
  const repos = [{ path, baseBranch: 'main' }] as Parameters<typeof snapshotScript>[0]
  return {
    root,
    path,
    repos,
    head: git(path, ['rev-parse', 'HEAD']),
    index: git(path, ['diff', '--cached']),
    status: git(path, ['status', '--porcelain']),
  }
}

describe('snapshot git commands', () => {
  test('restore forces local branch refs so an advanced base branch cannot block it', () => {
    const commands = checkout('/tmp/s', {
      fullName: 'org/repo',
      baseBranch: 'main',
      baseCommit: 'abc',
      workBranch: 'main',
      snapshotCommit: 'def',
      stagedCommit: null,
      currentBranch: 'main',
      path: '/repo',
      pullRequestUrl: null,
      bundle: 'repo-0.bundle',
    })
    expect(commands[0]).toContain("'+refs/heads/*:refs/heads/*'")
    expect(commands[0]).toContain("'+HEAD:refs/lunal/head'")
  })

  test.skipIf(process.platform === 'win32')('snapshot leaves the branch and index as they were and keeps files for upload', () => {
    const f = fixture()
    const result = spawnSync('bash', ['-lc', snapshotScript(f.repos)], {
      env: { ...process.env, HOME: f.root },
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)
    const line = result.stdout.split('\n').find((entry) => entry.includes('__LUNAL_SNAPSHOT__'))
    const dir = line?.slice(line.indexOf('__LUNAL_SNAPSHOT__') + '__LUNAL_SNAPSHOT__'.length).split(' ')[0]
    expect(dir, result.stdout).toBeTruthy()
    try {
      for (const file of ['repo-0.bundle', 'ignored.tar.gz', 'agent.tar.gz']) expect(existsSync(join(dir!, file)), file).toBe(true)
    } finally {
      rmSync(dir!, { recursive: true, force: true })
    }
    expect(git(f.path, ['rev-parse', 'HEAD'])).toBe(f.head)
    expect(git(f.path, ['diff', '--cached'])).toBe(f.index)
    expect(git(f.path, ['status', '--porcelain'])).toBe(f.status)
  })

  test.skipIf(process.platform === 'win32')('restore brings saved work back after the base branch advances', () => {
    const root = mkdtempSync(join(tmpdir(), 'lunal-restore-'))
    folders.push(root)
    const remote = join(root, 'remote.git')
    git(root, ['init', '-q', '--bare', '-b', 'main', remote])
    const seed = join(root, 'seed')
    git(root, ['clone', '-q', remote, seed])
    git(seed, ['config', 'user.email', 'test@example.com'])
    git(seed, ['config', 'user.name', 'Test'])
    writeFileSync(join(seed, 'base.txt'), 'base\n')
    git(seed, ['add', '-A'])
    git(seed, ['commit', '-q', '-m', 'base'])
    git(seed, ['push', '-q', 'origin', 'main'])
    const base = git(seed, ['rev-parse', 'HEAD'])

    const work = join(root, 'work')
    git(root, ['clone', '-q', remote, work])
    writeFileSync(join(work, 'saved.txt'), 'my saved work\n')
    const workHead = git(work, ['rev-parse', 'HEAD'])
    const tmp = join(root, 'tmp')
    mkdirSync(tmp)

    // Snapshot with the production script (same bash invocation as the daemon exec).
    const snapshot = spawnSync(
      'bash',
      ['-lc', snapshotScript([{ path: work, baseBranch: 'main' } as Parameters<typeof snapshotScript>[0][number]])],
      {
        env: { ...process.env, HOME: root, TMPDIR: tmp },
        encoding: 'utf8',
      },
    )
    expect(snapshot.status, snapshot.stderr).toBe(0)
    const line = snapshot.stdout.split('\n').find((entry) => entry.includes('__LUNAL_SNAPSHOT__'))!
    const [dir, , baseCommit, snap, stagedCommit, currentBranch] = line
      .slice(line.indexOf('__LUNAL_SNAPSHOT__') + '__LUNAL_SNAPSHOT__'.length)
      .split(' ')
    expect(baseCommit).toBe(base)

    // The base branch advances while the task sleeps.
    writeFileSync(join(seed, 'advanced.txt'), 'new on main\n')
    git(seed, ['add', '-A'])
    git(seed, ['commit', '-q', '-m', 'advance'])
    git(seed, ['push', '-q', 'origin', 'main'])
    const advanced = git(seed, ['rev-parse', 'HEAD'])
    expect(advanced).not.toBe(base)

    const fresh = join(root, 'fresh')
    git(root, ['clone', '-q', remote, fresh])
    expect(git(fresh, ['rev-parse', 'HEAD'])).toBe(advanced)
    git(fresh, ['fetch', '-q', 'origin', base])

    const commands = checkout(dir!, {
      fullName: 'org/repo',
      baseBranch: 'main',
      baseCommit: baseCommit!,
      workBranch: 'main',
      snapshotCommit: snap!,
      stagedCommit: stagedCommit === '-' ? null : stagedCommit!,
      currentBranch: currentBranch === '-' ? null : currentBranch!,
      path: join(fresh, 'repo'),
      pullRequestUrl: null,
      bundle: 'repo-0.bundle',
    })
    const result = spawnSync('bash', ['-lc', commands.join('\n')], { cwd: fresh, encoding: 'utf8' })
    expect(result.status, `${commands.join('\n')}\n${result.stderr}`).toBe(0)
    expect(readFileSync(join(fresh, 'saved.txt'), 'utf8')).toBe('my saved work\n')
    expect(git(fresh, ['rev-parse', 'HEAD'])).toBe(workHead)
    rmSync(dir!, { recursive: true, force: true })
  })

  test.skipIf(process.platform === 'win32')('rollback restores two repos and a detached HEAD when either bundle fails', () => {
    for (const failed of [0, 1]) {
      const f = fixture()
      const path2 = join(f.root, 'repo2')
      mkdirSync(path2)
      git(path2, ['init', '-q', '-b', 'main'])
      git(path2, ['config', 'user.email', 'test@example.com'])
      git(path2, ['config', 'user.name', 'Test'])
      writeFileSync(join(path2, 'base.txt'), 'base2\n')
      git(path2, ['add', '-A'])
      git(path2, ['commit', '-q', '-m', 'base'])
      git(path2, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
      writeFileSync(join(path2, 'staged.txt'), 's2\n')
      git(path2, ['add', 'staged.txt'])
      const head2 = git(path2, ['rev-parse', 'HEAD'])
      const index2 = git(path2, ['diff', '--cached'])
      const status2 = git(path2, ['status', '--porcelain'])
      git(f.path, ['checkout', '-q', '--detach', 'HEAD'])
      const repos = [...f.repos, { path: path2, baseBranch: 'main' }] as Parameters<typeof snapshotScript>[0]

      const bin = join(f.root, 'bin')
      mkdirSync(bin)
      const tmp = join(f.root, 'tmp')
      mkdirSync(tmp)
      const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
      const shim = join(bin, 'git')
      writeFileSync(shim, `#!/bin/sh\nfor a in "$@"; do case "$a" in *repo-${failed}.bundle) exit 42 ;; esac; done\nexec ${realGit} "$@"\n`)
      chmodSync(shim, 0o755)
      const result = spawnSync('bash', ['-lc', snapshotScript(repos)], {
        env: { ...process.env, HOME: f.root, TMPDIR: tmp, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      })
      expect(result.status, result.stderr).not.toBe(0)
      expect(git(f.path, ['rev-parse', 'HEAD'])).toBe(f.head)
      expect(git(f.path, ['diff', '--cached'])).toBe(f.index)
      expect(git(f.path, ['status', '--porcelain'])).toBe(f.status)
      expect(spawnSync('git', ['-C', f.path, 'symbolic-ref', '-q', 'HEAD']).status).not.toBe(0)
      expect(git(path2, ['rev-parse', 'HEAD'])).toBe(head2)
      expect(git(path2, ['diff', '--cached'])).toBe(index2)
      expect(git(path2, ['status', '--porcelain'])).toBe(status2)
      expect(readdirSync(tmp)).toEqual([]) // failed snapshot removes its temp dir
    }
  })

  test.skipIf(process.platform === 'win32')('legacy restore force-fetches saved work after base advances', () => {
    const root = mkdtempSync(join(tmpdir(), 'lunal-legacy-'))
    folders.push(root)
    const remote = join(root, 'remote.git')
    git(root, ['init', '-q', '--bare', '-b', 'main', remote])
    const seed = join(root, 'seed')
    git(root, ['clone', '-q', remote, seed])
    git(seed, ['config', 'user.email', 'test@example.com'])
    git(seed, ['config', 'user.name', 'Test'])
    writeFileSync(join(seed, 'base.txt'), 'base\n')
    git(seed, ['add', '-A'])
    git(seed, ['commit', '-q', '-m', 'base'])
    git(seed, ['push', '-q', 'origin', 'main'])
    const work = join(root, 'work')
    git(root, ['clone', '-q', remote, work])
    writeFileSync(join(work, 'saved.txt'), 'legacy work\n')
    git(work, ['add', '-A'])
    git(work, ['-c', 'user.name=Lunal', '-c', 'user.email=s@l', 'commit', '-q', '-m', 'lunal: snapshot'])
    const snap = git(work, ['rev-parse', 'HEAD'])
    const dir = join(root, 'snap')
    mkdirSync(dir)
    git(work, ['bundle', 'create', '-q', join(dir, 'repo-0.bundle'), 'HEAD'])
    git(work, ['reset', '-q', 'HEAD~1'])
    writeFileSync(join(seed, 'advanced.txt'), 'new\n')
    git(seed, ['add', '-A'])
    git(seed, ['commit', '-q', '-m', 'advance'])
    git(seed, ['push', '-q', 'origin', 'main'])
    const fresh = join(root, 'fresh')
    git(root, ['clone', '-q', remote, fresh])
    const commands = legacyCheckout(dir, {
      fullName: 'org/repo',
      baseBranch: 'main',
      baseCommit: 'x',
      workBranch: 'main',
      snapshotCommit: snap,
      stagedCommit: null,
      path: 'repo',
      pullRequestUrl: null,
      bundle: 'repo-0.bundle',
    })
    const result = spawnSync('bash', ['-lc', commands.join('\n')], { cwd: fresh, encoding: 'utf8' })
    expect(result.status, `${commands.join('\n')}\n${result.stderr}`).toBe(0)
    expect(readFileSync(join(fresh, 'saved.txt'), 'utf8')).toBe('legacy work\n')
  })

  test.skipIf(process.platform === 'win32')('a bundle failure rolls back temporary commits and the index', () => {
    const f = fixture()
    // Fail only `git bundle create`, as if the bundle write or upload step had broken.
    const bin = join(f.root, 'bin')
    spawnSync('mkdir', [bin])
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const shim = join(bin, 'git')
    writeFileSync(shim, `#!/bin/sh\nfor a in "$@"; do [ "$a" = bundle ] && exit 42; done\nexec ${realGit} "$@"\n`)
    chmodSync(shim, 0o755)

    const tmp = join(f.root, 'tmp')
    mkdirSync(tmp)
    const result = spawnSync('bash', ['-lc', snapshotScript(f.repos)], {
      env: { ...process.env, HOME: f.root, TMPDIR: tmp, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    })
    expect(result.status).not.toBe(0)
    expect(git(f.path, ['rev-parse', 'HEAD'])).toBe(f.head)
    expect(git(f.path, ['diff', '--cached'])).toBe(f.index)
    expect(git(f.path, ['status', '--porcelain'])).toBe(f.status)
    expect(result.stdout).not.toContain('__LUNAL_SNAPSHOT__')
    expect(readdirSync(tmp)).toEqual([])
  })
})
