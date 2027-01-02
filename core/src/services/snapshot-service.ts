import { randomBytes } from 'node:crypto'
import { posix } from 'node:path'
import { MAX_DAEMON_FILE_BYTES } from '@lunal/shared'
import type { Prisma, Sandbox, Task } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { deleteObjects, deletePrefix, getObject, listKeys, presignGet, presignPut, putObject, r2Enabled } from '../lib/r2.js'
import { callSandbox } from './daemon-service.js'
import { getRepoAccess } from './github-service.js'
import {
  authEnv,
  GIT_AUTH,
  projectAuthor,
  projectFirstCommit,
  projectInit,
  quote,
  sandboxRepos,
  tail,
  type SandboxRepo,
} from './repo-service.js'

/*
 * Task snapshots: before an unused sandbox is deleted, its work and the
 * agent's sessions go to R2; the task's next sandbox gets them back, so the
 * agent picks up where it left off.
 *
 *   users/<userId>/tasks/<taskId>/snapshots/<snapshotId>/
 *     repo-<n>.bundle  each repo's commits since its base, plus one holding the uncommitted work
 *     ignored.tar.gz   small git-ignored files (.env and the like); no dependencies or builds
 *     agent.tar.gz     the agents' session folders, without logins or caches
 *     manifest.json    what restoring needs; written last, so a snapshot without one is never used
 *
 * An empty project (made in the sandbox, on no GitHub repo) has nothing to be
 * cloned from again, so its bundle holds its whole history, and git repos made
 * or cloned inside it are saved as files.
 *
 * Dependencies aren't kept: they're installed again after a restore. Nothing
 * is pushed to GitHub. The sandbox moves the files itself through presigned
 * URLs, or through the daemon when it has no curl.
 */

export { r2Enabled as snapshotsEnabled }

const SNAPSHOT_COMMIT = 'lunal: snapshot'
const SNAPSHOT_GIT = 'git -c user.name=Lunal -c user.email=snapshot@lunal.invalid -c commit.gpgsign=false'
/** Snapshots kept per task: the current one and the one before. */
const KEEP_SNAPSHOTS = 2
const SCRIPT_TIMEOUT_MS = 5 * 60_000
const TRANSFER_TIMEOUT_MS = 10 * 60_000
const URL_TTL_SECONDS = 30 * 60
const AGENT_FILE = 'agent.tar.gz'
const IGNORED_FILE = 'ignored.tar.gz'
const MARKER = '__LUNAL_SNAPSHOT__'
const bundleFile = (index: number) => `repo-${index}.bundle`

/**
 * Agents keep their sessions in their own folders in $HOME (~/.claude,
 * ~/.codex, ~/.kimi-code, ~/.config/<agent>, ~/.local/share/<agent>…), and
 * there are dozens of agents. So everything there is saved except what's
 * known not to be an agent's: package stores, toolchains, caches, shells,
 * and secrets (SSH, cloud and git sign-ins).
 */
const STATE_ROOTS = ['.[!.]*', '.config/*', '.local/share/*', '.local/state/*', '.lunal/logins']

/** Never saved, from $HOME (shell patterns). */
const NOT_STATE = [
  // Holders whose contents are looked at one by one, and Lunal's own (but its logins' homes are kept).
  '.config',
  '.local',
  '.lunal',
  '.scp',
  // Package stores, toolchains, caches.
  '.cache',
  '.npm',
  '.yarn',
  '.pnpm-store',
  '.bun',
  '.deno',
  '.cargo',
  '.rustup',
  '.nvm',
  '.volta',
  '.fnm',
  '.pyenv',
  '.rbenv',
  '.gem',
  '.gradle',
  '.m2',
  '.ivy2',
  '.sbt',
  '.android',
  '.dotnet',
  '.nuget',
  '.conda',
  '.mamba',
  '.julia',
  '.ghcup',
  '.stack',
  '.opam',
  '.elan',
  '.sdkman',
  '.jdks',
  '.ollama',
  '.vscode-server',
  '.vscode-remote',
  '.cursor-server',
  '.windsurf-server',
  '.java',
  '.mozilla',
  '.pki',
  '.dbus',
  '.config/pnpm',
  '.config/yarn',
  '.config/npm',
  '.config/git',
  '.config/fish',
  '.config/htop',
  '.local/share/pnpm',
  '.local/share/uv',
  '.local/share/virtualenvs',
  '.local/share/Trash',
  '.local/share/containers',
  '.local/share/flatpak',
  '.local/share/fonts',
  '.local/share/mise',
  '.local/share/fnm',
  '.local/share/pipx',
  '.local/share/ollama',
  '.local/share/nvim',
  '.local/share/code-server',
  '.local/share/pdm',
  '.local/share/hatch',
  '.local/state/pnpm',
  '.local/state/nvim',
  '.local/state/mise',
  // Secrets: sign-ins that aren't the agents'.
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.gcloud',
  '.docker',
  '.netrc',
  '.git-credentials',
  '.npmrc',
  '.pypirc',
  '.vnc',
  '.Xauthority',
  '.ICEauthority',
  '.config/gh',
  '.config/glab-cli',
  '.config/gcloud',
  // Shell and editor leftovers, which the image has its own of.
  '.bash*',
  '.profile',
  '.zsh*',
  '.zprofile',
  '.zlogin',
  '.zcompdump*',
  '.gitconfig',
  '.python_history',
  '.node_repl_history',
  '.lesshst',
  '.wget-hsts',
  '.viminfo',
  '.sudo_as_admin_successful',
  '.hushlogin',
  '.selected_editor',
  '.yarnrc',
  '.yarnrc.yml',
]

/** Left out of the agents' folders: sign-ins (they're written again at each start), installs and caches. */
const AGENT_EXCLUDES = [
  'auth.json',
  '.credentials.json',
  'oauth_creds.json',
  'google_accounts.json',
  '*/credentials',
  '*.key',
  '.claude/local',
  '*/node_modules',
  '*/cache',
  '*/.cache',
  '*/bin',
  '*/log',
  '*/logs',
]

/** Git-ignored folders that are rebuilt, not saved. */
const REBUILT = [
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  'dist',
  'build',
  'target',
  'out',
  'coverage',
  '.gradle',
  '.parcel-cache',
  'vendor',
  '.terraform',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.eggs',
  '.angular',
  '.expo',
  '.vercel',
  '.output',
  '.astro',
  'storybook-static',
  '.dart_tool',
  'Pods',
  'DerivedData',
  '.serverless',
  '.git',
]
/** Files outside git larger than this aren't saved. */
const EXTRA_MAX_KB = 50 * 1024
/** At most this many files outside git are saved. */
const EXTRA_MAX_FILES = 50_000
/** An agent folder bigger than this isn't saved (something's install, not a conversation). */
const STATE_MAX_KB = 1024 * 1024

interface ManifestRepo {
  fullName: string
  /** An empty project: the bundle holds all of it, and nothing is cloned. */
  local?: true
  baseBranch: string
  /** The base branch commit the work branch started from (the bundle's prerequisite). Empty for a local one. */
  baseCommit: string
  workBranch: string
  /** Holds the uncommitted work; undone after restoring. */
  snapshotCommit: string
  /** Holds what was staged, under the snapshot commit; null when nothing could be (a merge mid-conflict). Absent in older saves. */
  stagedCommit?: string | null
  /** The branch that was checked out; null when detached. Absent in older saves (it was the work branch). */
  currentBranch?: string | null
  /** Restored to the same path: agents key their sessions by working directory. */
  path: string
  pullRequestUrl: string | null
  bundle: string
}

interface Manifest {
  version: 2
  taskId: string
  repos: ManifestRepo[]
  /** Where the agent works. */
  workPath: string
  /** Each chat's agent session, by chat id (the sessions themselves are in agent.tar.gz). */
  agentSessions: Record<string, string | null>
  /** Whether ignored.tar.gz is there (snapshots from before it weren't). */
  ignored?: boolean
  home: string
  createdAt: string
}

export const taskPrefix = (userId: string, taskId: string) => `users/${userId}/tasks/${taskId}/`
const snapshotPrefix = (userId: string, taskId: string, snapshotId: string) => `${taskPrefix(userId, taskId)}snapshots/${snapshotId}/`

/** Sorts by time as text. */
const newSnapshotId = () => `${Date.now().toString(36).padStart(10, '0')}-${randomBytes(4).toString('hex')}`

const exec = (userId: string, sandboxId: string, command: string, timeoutMs: number, env?: Record<string, string>) =>
  callSandbox(userId, sandboxId, 'exec', { command, env, timeoutMs }, { timeoutMs: timeoutMs + 15_000 })

/** The line a script printed after MARKER. */
const resultLine = (stdout: string) =>
  stdout
    .split('\n')
    .reverse()
    .find((line) => line.startsWith(MARKER))
    ?.slice(MARKER.length)
    .trim()

const fail = (code: string, what: string, output: { stdout: string; stderr: string }) =>
  new HttpError(422, code, `${what}: ${tail(output.stderr || output.stdout)}`)

const tooLargeWithoutCurl = (file: string) =>
  new HttpError(422, 'snapshot_too_large', `The snapshot’s ${file} is too large to move without curl.`)

/** Uploads files from a sandbox folder to R2: by the sandbox itself when it has curl, else through the daemon. */
const upload = async (userId: string, sandboxId: string, dir: string, prefix: string, files: string[]) => {
  const urls = await Promise.all(files.map((file) => presignPut(`${prefix}${file}`, URL_TTL_SECONDS)))
  const env = Object.fromEntries(urls.map((url, i) => [`URL_${i}`, url]))
  const command = [
    'command -v curl >/dev/null 2>&1 || exit 127',
    ...files.map((file, i) => `curl -sSf --retry 3 -X PUT -T ${quote(`${dir}/${file}`)} "$URL_${i}"`),
  ].join(' && ')
  const result = await exec(userId, sandboxId, command, TRANSFER_TIMEOUT_MS, env)
  if (result.exitCode === 0) return
  if (result.exitCode !== 127) throw fail('snapshot_upload_failed', 'Couldn’t upload the snapshot', result)
  for (const file of files) {
    const read = await callSandbox(
      userId,
      sandboxId,
      'fs.read',
      { path: `${dir}/${file}`, maxBytes: MAX_DAEMON_FILE_BYTES },
      { timeoutMs: 120_000 },
    )
    if (read.type !== 'file' || read.tooLarge) throw tooLargeWithoutCurl(file)
    await putObject(`${prefix}${file}`, Buffer.from(read.base64, 'base64'), 'application/octet-stream')
  }
}

/** Downloads a snapshot's files into a sandbox folder: by the sandbox itself when it has curl, else through the daemon. */
const download = async (userId: string, sandboxId: string, dir: string, prefix: string, files: string[]) => {
  const urls = await Promise.all(files.map((file) => presignGet(`${prefix}${file}`, URL_TTL_SECONDS)))
  const env = Object.fromEntries(urls.map((url, i) => [`URL_${i}`, url]))
  const command = [
    'command -v curl >/dev/null 2>&1 || exit 127',
    ...files.map((file, i) => `curl -sSf --retry 3 -o ${quote(`${dir}/${file}`)} "$URL_${i}"`),
  ].join(' && ')
  const result = await exec(userId, sandboxId, command, TRANSFER_TIMEOUT_MS, env)
  if (result.exitCode === 0) return
  if (result.exitCode !== 127) throw fail('snapshot_download_failed', 'Couldn’t download the snapshot', result)
  for (const file of files) {
    const object = await getObject(`${prefix}${file}`)
    if (!object) throw new HttpError(404, 'snapshot_missing', `The snapshot’s ${file} is missing.`)
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of object.body ?? []) {
      size += chunk.byteLength
      if (size > MAX_DAEMON_FILE_BYTES) throw tooLargeWithoutCurl(file)
      chunks.push(chunk)
    }
    const base64 = Buffer.concat(chunks, size).toString('base64')
    await callSandbox(userId, sandboxId, 'fs.write', { path: `${dir}/${file}`, base64 }, { timeoutMs: 120_000 })
  }
}

/** Undoes the temporary snapshot commits and saved index if the snapshot fails partway. */
const rollbackScript = (repos: SandboxRepo[]) =>
  [
    'set +e',
    ...repos.flatMap((repo, i) => [
      // Only repos this run reached (ORIG set and index saved) are restored.
      `if [ -n "$ORIG_${i}" ] && [ -f "$D/index-${i}" ] && cd ${quote(repo.path)} 2>/dev/null; then`,
      `  cp "$D/index-${i}" "$(git rev-parse --git-path index)"`,
      `  if [ -n "$ORIG_REF_${i}" ]; then git symbolic-ref HEAD "$ORIG_REF_${i}" && git update-ref "$ORIG_REF_${i}" "$ORIG_${i}"; else git update-ref --no-deref HEAD "$ORIG_${i}"; fi`,
      'fi',
    ]),
  ].join('\n')

/**
 * The git repos inside an empty project (an app a tool started with its own
 * git, a public repo the agent cloned), listed in $D/nested and as "$@": all
 * but those. Git would only note the commit they're on, or refuse them.
 */
const findNested = [
  "find . -type d -name node_modules -prune -o -path ./.git -prune -o -type d -name .git -print -prune 2>/dev/null | sed -e 's#^\\./##' -e 's#/\\.git$##' > \"$D/nested\"",
  'set -- .',
  'while IFS= read -r g; do set -- "$@" ":(exclude,literal)$g"; done < "$D/nested"',
]

/** Saves those whole, history and all, and the project's own git settings (its remotes, who commits are by). */
const keepNested = [
  'while IFS= read -r g; do',
  '  keep "$PWD/$g"',
  // The folder itself: tar takes all of it, with the empty ones git needs to know it for a repo.
  `  printf '%s\\0' "\${PWD#/}/$g/.git" >> "$D/ignored.list"`,
  'done < "$D/nested"',
  'keep "$PWD/.git/config"',
]

/** In each repo: commit everything, bundle since the base, undo the commit. Lists small ignored files. */
export const snapshotScript = (repos: SandboxRepo[]) => {
  const rebuilt = REBUILT.map((name) => `-e ${quote(`(^|/)${name.replaceAll('.', '\\.')}/`)}`).join(' ')
  return [
    'set -e',
    `unset ${repos.flatMap((_, i) => [`ORIG_${i}`, `ORIG_REF_${i}`]).join(' ')}`,
    'D=$(mktemp -d)',
    'export D',
    'OK=0',
    `printf '%s\\n' ${rollbackScript(repos).split('\n').map(quote).join(' ')} > "$D/rollback.sh"`,
    'CLEANED=0',
    'cleanup() {',
    '  [ "$CLEANED" = 1 ] && return',
    '  CLEANED=1',
    // On success $D is kept for the upload; snapshotSandbox removes it in its finally.
    '  [ "$OK" = 1 ] && return',
    '  sh "$D/rollback.sh" 2>/dev/null || true',
    '  rm -rf "$D"',
    '}',
    'trap cleanup EXIT',
    'trap "cleanup; exit 1" INT TERM HUP',
    'OUT=""',
    ': > "$D/ignored.list"',
    // Adds a file, or a folder's files, outside git to the extras: not rebuilt folders, nothing large.
    'keep() {',
    `  if [ -f "$1" ]; then [ "$(wc -c < "$1")" -le ${EXTRA_MAX_KB * 1024} ] && printf '%s\\0' "\${1#/}" >> "$D/ignored.list"; return 0; fi`,
    // List symlinks themselves, even dangling ones. NUL separators keep newlines and backslashes literal through tar.
    `  [ -d "$1" ] && (cd / && find "\${1#/}" -type d \\( ${REBUILT.map((name) => `-name ${quote(name)}`).join(' -o ')} \\) -prune -o -type l -print0 -o -type f -size -${EXTRA_MAX_KB}k -print0 2>/dev/null) >> "$D/ignored.list"`,
    '  return 0',
    '}',
    ...repos.flatMap((repo, i) => [
      `cd ${quote(repo.path)}`,
      // An agent may have started its git over: it still needs a commit to save from.
      ...(repo.local
        ? [
            ...projectInit,
            projectFirstCommit,
            // Git makes the index with the first add: there may be none yet.
            '[ -f "$(git rev-parse --git-path index)" ] || git read-tree HEAD',
            ...findNested,
          ]
        : []),
      // Save the branch and index so a failure after the temporary commits can put them back.
      // Assign separately from export so set -e catches an unborn branch.
      `ORIG_${i}=$(git rev-parse HEAD)`,
      `export ORIG_${i}`,
      `ORIG_REF_${i}=$(git symbolic-ref -q HEAD || true)`,
      `export ORIG_REF_${i}`,
      `cp "$(git rev-parse --git-path index)" "$D/index-${i}"`,
      // Where the work left the base: what the bundle can leave out, as the base has it.
      repo.local
        ? 'BASE=-'
        : `BASE=$(git merge-base HEAD ${quote(`refs/remotes/origin/${repo.baseBranch}`)} 2>/dev/null || git rev-parse --verify ${quote(`refs/remotes/origin/${repo.baseBranch}^{commit}`)})`,
      'CUR=$(git symbolic-ref --short -q HEAD || true)',
      // What's staged goes in its own commit (not mid-conflict, when git can't commit the index), then the rest.
      'STAGED=-',
      `if [ -z "$(git ls-files -u)" ]; then ${SNAPSHOT_GIT} commit --quiet --no-verify --allow-empty -m ${quote(`${SNAPSHOT_COMMIT} (staged)`)}; STAGED=$(git rev-parse HEAD); fi`,
      repo.local ? 'git add -A -- "$@"' : 'git add -A',
      `${SNAPSHOT_GIT} commit --quiet --no-verify --allow-empty -m ${quote(SNAPSHOT_COMMIT)}`,
      'SNAP=$(git rev-parse HEAD)',
      // Every local branch and the latest stash too, not only the one checked out.
      'REFS=HEAD; git show-ref -q --verify refs/stash && REFS="$REFS refs/stash"',
      `git bundle create --quiet "$D/${bundleFile(i)}" $REFS --branches${repo.local ? '' : ' "^$BASE"'}`,
      // Back as it was: the snapshot commit undone, then the staged one, still staged.
      'git reset --quiet HEAD~1',
      '[ "$STAGED" = - ] || git reset --quiet --soft HEAD~1',
      'OUT="$OUT $BASE $SNAP $STAGED ${CUR:--}"',
      // Ignored files and folders worth keeping (.env, local config, data): not the rebuilt ones.
      `git ls-files -o -i --exclude-standard --directory | grep -Ev ${rebuilt} | while IFS= read -r f; do keep "$PWD/\${f%/}"; done || true`,
      ...(repo.local ? keepNested : []),
    ]),
    // Files beside the repos (a new folder in the workspace) and loose files in $HOME.
    `for parent in ${[...new Set(repos.map((repo) => posix.dirname(repo.path)))].map(quote).join(' ')}; do`,
    '  [ "$parent" = "$HOME" ] && continue',
    '  for e in "$parent"/* "$parent"/.[!.]*; do',
    '    [ -e "$e" ] || continue',
    `    case "$e" in ${repos.map((repo) => quote(repo.path)).join('|')}) continue ;; esac`,
    `    [ "$e" = "$HOME" ] || keep "$e"`,
    '  done',
    'done',
    'for e in "$HOME"/*; do [ -f "$e" ] && keep "$e"; done',
    'sort -zu "$D/ignored.list" > "$D/ignored.unique"',
    `head -z -n ${EXTRA_MAX_FILES} "$D/ignored.unique" > "$D/ignored.sorted"`,
    `tar -czf "$D/${IGNORED_FILE}" -C / --null -T "$D/ignored.sorted" 2>/dev/null || [ $? -eq 1 ]`,
    // The agents' folders: whatever is in $HOME but the known non-agent things.
    `: > "$D/agent.list"`,
    `(cd "$HOME" && for p in ${STATE_ROOTS.join(' ')}; do`,
    '  [ -e "$p" ] || continue',
    `  case "$p" in ${NOT_STATE.join('|')}) continue ;; esac`,
    `  [ "$(du -sk "$p" 2>/dev/null | cut -f1)" -le ${STATE_MAX_KB} ] || continue`,
    `  printf '%s\\n' "$p" >> "$D/agent.list"`,
    'done)',
    `tar -czf "$D/${AGENT_FILE}" ${AGENT_EXCLUDES.map((pattern) => `--exclude=${quote(pattern)}`).join(' ')} -C "$HOME" -T "$D/agent.list" 2>/dev/null || [ $? -eq 1 ]`,
    'OK=1',
    `echo "${MARKER}$D $HOME$OUT"`,
  ].join('\n')
}

/**
 * Saves the task's work and agent sessions from its sandbox to R2 and
 * returns the snapshot's id. The sandbox is left as it was. Doesn't touch
 * the task: the caller records the id once the sandbox is really going away.
 */
export const snapshotSandbox = async (userId: string, task: Task, sandbox: Sandbox): Promise<string> => {
  const repos = sandboxRepos(sandbox)
  if (!repos.length || !sandbox.repoPath) throw new HttpError(409, 'no_repo', 'Nothing to snapshot: no repo was cloned.')

  const script = snapshotScript(repos)
  const result = await exec(userId, sandbox.id, script, SCRIPT_TIMEOUT_MS)
  const [dir, home, ...commits] = resultLine(result.stdout)?.split(' ') ?? []
  if (result.exitCode !== 0 || !dir || !home || commits.length !== repos.length * 4) {
    throw fail('snapshot_failed', 'Couldn’t snapshot the sandbox', result)
  }

  const snapshotId = newSnapshotId()
  const prefix = snapshotPrefix(userId, task.id, snapshotId)
  try {
    await upload(userId, sandbox.id, dir, prefix, [...repos.map((_, i) => bundleFile(i)), IGNORED_FILE, AGENT_FILE])
    const chats = await prisma.taskChat.findMany({ where: { taskId: task.id }, select: { id: true, agentSessionId: true } })
    const manifest: Manifest = {
      version: 2,
      taskId: task.id,
      repos: repos.map((repo, i) => ({
        fullName: repo.fullName,
        ...(repo.local && { local: true as const }),
        baseBranch: repo.baseBranch,
        baseCommit: repo.local ? '' : commits[i * 4]!,
        workBranch: repo.branch,
        snapshotCommit: commits[i * 4 + 1]!,
        stagedCommit: commits[i * 4 + 2] === '-' ? null : commits[i * 4 + 2]!,
        currentBranch: commits[i * 4 + 3] === '-' ? null : commits[i * 4 + 3]!,
        path: repo.path,
        pullRequestUrl: repo.pullRequestUrl,
        bundle: bundleFile(i),
      })),
      workPath: sandbox.repoPath,
      agentSessions: Object.fromEntries(chats.map((chat) => [chat.id, chat.agentSessionId])),
      ignored: true,
      home,
      createdAt: new Date().toISOString(),
    }
    await putObject(`${prefix}manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json')
  } catch (error) {
    await deletePrefix(prefix).catch((cleanupError: unknown) =>
      console.warn(
        '[snapshot] couldn’t remove incomplete snapshot for',
        task.id,
        cleanupError instanceof Error ? cleanupError.message : cleanupError,
      ),
    )
    throw error
  } finally {
    await exec(userId, sandbox.id, `rm -rf ${quote(dir)}`, 30_000).catch(() => {})
  }
  return snapshotId
}

/**
 * Puts a repo back as it was saved: every local branch and the latest stash,
 * the branch that was checked out, what was staged still staged, and the
 * rest uncommitted.
 */
export const checkout = (dir: string, repo: ManifestRepo) => {
  const bundle = quote(`${dir}/${repo.bundle}`)
  return [
    // --update-head-ok: the clone may be on a branch the bundle has too. Force: the base
    // branch may have advanced since the snapshot was taken, so local refs aren't fast-forwards.
    `git fetch --quiet --update-head-ok ${bundle} '+refs/heads/*:refs/heads/*' '+HEAD:refs/lunal/head'`,
    `if git bundle list-heads ${bundle} | grep -q ' refs/stash$'; then`,
    `  git fetch --quiet ${bundle} 'refs/stash:refs/lunal/stash'`,
    "  git update-ref --create-reflog -m 'restored' refs/stash refs/lunal/stash && git update-ref -d refs/lunal/stash",
    'fi',
    repo.currentBranch ? `git checkout --quiet -f ${quote(repo.currentBranch)}` : 'git checkout --quiet -f --detach refs/lunal/head',
    'git reset --quiet --hard refs/lunal/head',
    'git update-ref -d refs/lunal/head',
    // Undo the snapshot commit (its changes uncommitted again), then the staged one (its changes staged again).
    `if [ "$(git rev-parse HEAD)" = ${quote(repo.snapshotCommit)} ]; then`,
    '  git reset --quiet HEAD~1',
    ...(repo.stagedCommit ? [`  [ "$(git rev-parse HEAD)" = ${quote(repo.stagedCommit)} ] && git reset --quiet --soft HEAD~1`] : []),
    'fi',
  ]
}

/** Saves from before branches and staging were kept: the work branch, all of it uncommitted. */
export const legacyCheckout = (dir: string, repo: ManifestRepo) => [
  // Force: the base branch may have advanced since the snapshot was taken.
  `git fetch --quiet --update-head-ok ${quote(`${dir}/${repo.bundle}`)} ${quote(`+HEAD:refs/heads/${repo.workBranch}`)}`,
  `git checkout --quiet -f ${quote(repo.workBranch)}`,
  `[ "$(git rev-parse HEAD)" = ${quote(repo.snapshotCommit)} ] && git reset --quiet HEAD~1`,
]

/** An empty project put back from its bundle: git again, its branches and what wasn't committed. */
export const restoreProject = (dir: string, repo: ManifestRepo) => [
  'set -e',
  `mkdir -p ${quote(repo.path)}`,
  `cd ${quote(repo.path)}`,
  ...projectInit,
  ...checkout(dir, repo),
]

/** Looks for each repo's dependencies and installs them, in the background. In an empty project, for the apps in its folders too. */
const installScript = (repos: Pick<ManifestRepo, 'path' | 'local'>[]) =>
  [
    `for dir in ${repos.flatMap((repo) => [quote(repo.path), ...(repo.local ? [`${quote(repo.path)}/*/`] : [])]).join(' ')}; do`,
    '  cd "$dir" 2>/dev/null || continue',
    '  if [ -f package.json ] && [ ! -d node_modules ]; then',
    '    if [ -f pnpm-lock.yaml ]; then (command -v pnpm >/dev/null 2>&1 || corepack enable >/dev/null 2>&1 || npm i -g pnpm >/dev/null 2>&1); pnpm install --frozen-lockfile || pnpm install',
    '    elif [ -f bun.lock ] || [ -f bun.lockb ]; then bun install',
    '    elif [ -f yarn.lock ]; then (command -v yarn >/dev/null 2>&1 || corepack enable >/dev/null 2>&1); yarn install --frozen-lockfile || yarn install',
    '    elif [ -f package-lock.json ]; then npm ci || npm install',
    '    else npm install; fi',
    '  fi',
    '  if [ -f uv.lock ] && [ ! -d .venv ] && command -v uv >/dev/null 2>&1; then uv sync; fi',
    '  if [ -f poetry.lock ] && [ ! -d .venv ] && command -v poetry >/dev/null 2>&1; then poetry install; fi',
    'done',
    `rm -f ${INSTALL_MARKER}`,
  ].join('\n')

const INSTALL_LOG = '/tmp/lunal-install.log'
/** There while dependencies install after a restore: restored terminals wait for it to go. */
export const INSTALL_MARKER = '/tmp/lunal-install.running'

/**
 * Restores a task's snapshot into a fresh sandbox: each repo at the same path
 * on the same work branch with uncommitted work back in place, the ignored
 * files, and the agents' sessions; then starts installing dependencies in the
 * background. Returns the updated sandbox and each chat's agent session.
 */
export const restoreSnapshot = async (userId: string, task: Task, sandboxId: string, snapshotId: string) => {
  const prefix = snapshotPrefix(userId, task.id, snapshotId)
  const object = await getObject(`${prefix}manifest.json`)
  if (!object) throw new HttpError(404, 'snapshot_missing', 'The task’s saved work is missing.')
  const manifest = JSON.parse(await object.text()) as Manifest
  if (manifest.version !== 2) throw new HttpError(422, 'snapshot_unsupported', 'The task’s saved work is from an older version.')

  const prepared = await exec(
    userId,
    sandboxId,
    `command -v git >/dev/null 2>&1 || { echo "git not found." >&2; exit 127; }\necho "${MARKER}$(mktemp -d)"`,
    30_000,
  )
  const dir = resultLine(prepared.stdout)
  if (prepared.exitCode !== 0 || !dir) throw fail('restore_failed', 'Couldn’t prepare the sandbox', prepared)

  try {
    const files = [...manifest.repos.map((repo) => repo.bundle), ...(manifest.ignored ? [IGNORED_FILE] : []), AGENT_FILE]
    await download(userId, sandboxId, dir, prefix, files)
    for (const repo of manifest.repos) {
      if (repo.local) {
        const script = [...restoreProject(dir, repo), ...(await projectAuthor(userId)), `echo "${MARKER}ok"`].join('\n')
        const result = await exec(userId, sandboxId, script, SCRIPT_TIMEOUT_MS)
        if (result.exitCode !== 0 || resultLine(result.stdout) !== 'ok')
          throw fail('restore_failed', 'Couldn’t restore the project', result)
        continue
      }
      const access = await getRepoAccess(userId, repo.fullName, 'pull')
      const path = quote(repo.path)
      const script = [
        'set -e',
        `mkdir -p "$(dirname ${path})"`,
        `[ -d ${path}/.git ] || ${GIT_AUTH} clone --quiet --branch ${quote(repo.baseBranch)} ${quote(`https://github.com/${access.fullName}.git`)} ${path}`,
        `cd ${path}`,
        // The bundle needs the commit the work started from; fetch it if the base branch has moved on without it.
        `git cat-file -e ${quote(`${repo.baseCommit}^{commit}`)} 2>/dev/null || ${GIT_AUTH} fetch --quiet origin ${quote(repo.baseCommit)}`,
        ...(repo.currentBranch === undefined ? legacyCheckout(dir, repo) : checkout(dir, repo)),
        `git config user.name ${quote(access.author.name)}`,
        `git config user.email ${quote(access.author.email)}`,
        `echo "${MARKER}ok"`,
      ].join('\n')
      const result = await exec(userId, sandboxId, script, SCRIPT_TIMEOUT_MS, authEnv(access))
      if (result.exitCode !== 0 || resultLine(result.stdout) !== 'ok')
        throw fail('restore_failed', `Couldn’t restore ${repo.fullName}`, result)
    }

    const unpack = [
      'set -e',
      ...(manifest.ignored ? [`tar -xzf ${quote(`${dir}/${IGNORED_FILE}`)} -C /`] : []),
      `mkdir -p "$HOME" && tar -xzf ${quote(`${dir}/${AGENT_FILE}`)} -C "$HOME"`,
      `echo "${MARKER}ok"`,
    ].join('\n')
    const unpacked = await exec(userId, sandboxId, unpack, 120_000)
    if (unpacked.exitCode !== 0 || resultLine(unpacked.stdout) !== 'ok')
      throw fail('restore_failed', 'Couldn’t restore the agent’s sessions', unpacked)
  } catch (error) {
    // Leave room for plain clones if the caller falls back to them.
    await exec(userId, sandboxId, `rm -rf ${manifest.repos.map((repo) => quote(repo.path)).join(' ')}`, 30_000).catch(() => {})
    throw error
  } finally {
    await exec(userId, sandboxId, `rm -rf ${quote(dir)}`, 30_000).catch(() => {})
  }

  // Dependencies come back on their own while the agent starts.
  const install = installScript(manifest.repos)
  await exec(
    userId,
    sandboxId,
    `touch ${INSTALL_MARKER}; if command -v setsid >/dev/null 2>&1; then setsid nohup sh -c ${quote(install)} > ${INSTALL_LOG} 2>&1 < /dev/null & else nohup sh -c ${quote(install)} > ${INSTALL_LOG} 2>&1 < /dev/null & fi`,
    30_000,
  ).catch((error: unknown) => console.warn('[snapshot] dependency install didn’t start', sandboxId, error))

  const repos: SandboxRepo[] = manifest.repos.map((repo) => ({
    fullName: repo.fullName,
    ...(repo.local && { local: true as const }),
    baseBranch: repo.baseBranch,
    branch: repo.workBranch,
    path: repo.path,
    pullRequestUrl: repo.pullRequestUrl,
  }))
  const sandbox = await prisma.sandbox.update({
    where: { id: sandboxId },
    data: { repos: repos as unknown as Prisma.InputJsonValue, repoPath: manifest.workPath },
  })
  return { sandbox, agentSessions: manifest.agentSessions }
}

/** Deletes all but the task's newest snapshots. */
export const pruneSnapshots = async (userId: string, taskId: string) => {
  try {
    const keys = await listKeys(`${taskPrefix(userId, taskId)}snapshots/`)
    const idOf = (key: string) => key.split('/').at(-2)!
    const ids = [...new Set(keys.map(idOf))].sort().reverse()
    const stale = new Set(ids.slice(KEEP_SNAPSHOTS))
    const toDelete = keys.filter((key) => stale.has(idOf(key)))
    if (toDelete.length) await deleteObjects(toDelete)
  } catch (error) {
    // Cleanup callers ignore a failed prune because the new snapshot is already saved.
    console.warn('[snapshot] couldn’t prune snapshots for', taskId, error instanceof Error ? error.message : error)
    throw error
  }
}

/** Deletes every snapshot of a task. */
export const deleteTaskSnapshots = (userId: string, taskId: string) => deletePrefix(taskPrefix(userId, taskId))
