import { posix } from 'node:path'
import type { Prisma, Sandbox } from '../generated/prisma/client.js'
import { badRequest, HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { callSandbox } from './daemon-service.js'
import { splitRepoEnvKey } from './environment-service.js'
import { BRANCH_PATTERN, commitAuthor, getRepoAccess, type RepoAccess, type RepoRef } from './github-service.js'
import { getSandbox } from './sandbox-service.js'

/*
 * Repos in a sandbox, cloned by its daemon.
 *
 * Git auth: the repo-scoped installation token goes in as an env var of the
 * one command and is sent as an HTTP header, so it's never written to
 * .git/config, the remote URL, or anything the agent can read later.
 */

export const GIT_AUTH = `git -c http.https://github.com/.extraheader="AUTHORIZATION: basic $GIT_AUTH"`
const GIT_TIMEOUT_MS = 5 * 60_000
const MARKER = '__LUNAL_RESULT__'
/** Where clones go in a sandbox. */
const WORKSPACE = '$HOME/workspace'

export const tail = (text: string, chars = 600) => (text.length > chars ? `…${text.slice(-chars)}` : text)

/** Single-quotes a string for POSIX shells. */
export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export const authEnv = (access: RepoAccess) => ({
  GIT_AUTH: Buffer.from(`x-access-token:${access.token}`).toString('base64'),
  GIT_TERMINAL_PROMPT: '0',
})

/** The line a script printed after MARKER. */
const resultLine = (stdout: string) =>
  stdout
    .split('\n')
    .reverse()
    .find((line) => line.startsWith(MARKER))
    ?.slice(MARKER.length)
    .trim()

/** A repo in a sandbox: cloned from GitHub, or an empty project's own. */
export interface SandboxRepo {
  /** owner/name, or PROJECT_NAME for an empty project. */
  fullName: string
  /** An empty project: made in the sandbox, on no GitHub repo, so all of it is saved with the task's work. */
  local?: true
  /** The branch the work started from, and that pull requests target. */
  baseBranch: string
  /** The work branch. */
  branch: string
  /** Absolute path of the clone. */
  path: string
  pullRequestUrl: string | null
}

export const sandboxRepos = (sandbox: Pick<Sandbox, 'repos'>): SandboxRepo[] =>
  Array.isArray(sandbox.repos) ? (sandbox.repos as unknown as SandboxRepo[]) : []

/** Each repo's folder: its name, or owner-name when two share a name. */
const repoFolders = (fullNames: string[]) => {
  const names = fullNames.map((fullName) => fullName.split('/')[1]!.toLowerCase())
  return fullNames.map((fullName, i) =>
    names.indexOf(names[i]!) === names.lastIndexOf(names[i]!) ? fullName.split('/')[1]! : fullName.replace('/', '-'),
  )
}

/** Where the work happens: the one clone, or the folder holding several. */
const workPath = (paths: string[]) => (paths.length === 1 ? paths[0]! : posix.dirname(paths[0]!))

/** Work branches start with this when the user hasn't set their own prefix. */
export const DEFAULT_BRANCH_PREFIX = 'lunal/'

/** A few words of the task's first message, for its branch: "Add search to the sidebar" → "add-search-to-the-sidebar". */
export const branchWords = (text: string) => {
  const words = (text.split('\n')[0] ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .match(/[a-z0-9]+/g)
  let name = ''
  for (const word of words ?? []) {
    if ((name + '-' + word).length > 40) break
    name = name ? `${name}-${word}` : word
  }
  return name
}

/** The work branch: the prefix, words from the first message, and a bit of the sandbox's id (one per sandbox). */
export const workBranchName = (prefix: string | null, message: string | undefined, sandboxId: string) => {
  const id = sandboxId.slice(-6).toLowerCase()
  const words = message ? branchWords(message) : ''
  // "t3" and "t3/" both give "t3/…"; a prefix ending in "-" or "_" runs on.
  const start = prefix ?? DEFAULT_BRANCH_PREFIX
  const named = `${start && !/[/_-]$/.test(start) ? `${start}/` : start}${words ? `${words}-` : ''}${id}`
  return BRANCH_PATTERN.test(named) ? named : `${DEFAULT_BRANCH_PREFIX}${sandboxId.slice(-10)}`
}

/**
 * Gets each repo into the sandbox on a fresh work branch from its base: a
 * clone, or where one is there already, the latest base checked out over it.
 * Records the repos on the sandbox.
 */
export const prepareRepos = async (
  userId: string,
  sandboxId: string,
  repos: RepoRef[],
  /** onBase: the agent works on each repo's base branch itself (pushes go straight to it); else a branch named from the first message. */
  options: { onBase?: boolean; firstMessage?: string } = {},
) => {
  const sandbox = await getSandbox(userId, sandboxId)
  const user = options.onBase ? null : await prisma.user.findUnique({ where: { id: userId }, select: { branchPrefix: true } })
  const newBranch = options.onBase ? null : workBranchName(user?.branchPrefix ?? null, options.firstMessage, sandbox.id)
  const folders = repoFolders(repos.map((repo) => repo.fullName))
  const prepared: SandboxRepo[] = []

  for (const [i, repo] of repos.entries()) {
    if (repo.baseBranch && !BRANCH_PATTERN.test(repo.baseBranch)) throw badRequest('invalid_branch', 'Invalid branch name.')
    const access = await getRepoAccess(userId, repo.fullName, 'pull')
    const base = repo.baseBranch || access.defaultBranch
    const workBranch = newBranch ?? base
    const folder = quote(folders[i]!)
    const script = [
      'set -e',
      `command -v git >/dev/null 2>&1 || { echo "git not found in this sandbox." >&2; exit 127; }`,
      `mkdir -p "${WORKSPACE}" && cd "${WORKSPACE}"`,
      `if [ -d ${folder}/.git ]; then`,
      `  cd ${folder}`,
      `  ${GIT_AUTH} fetch --quiet origin ${quote(base)}`,
      `  git checkout --quiet -f -B ${quote(workBranch)} FETCH_HEAD`,
      'else',
      `  ${GIT_AUTH} clone --quiet --branch ${quote(base)} ${quote(`https://github.com/${access.fullName}.git`)} ${folder}`,
      `  cd ${folder}`,
      ...(newBranch ? [`  git checkout --quiet -b ${quote(workBranch)}`] : []),
      'fi',
      `git config user.name ${quote(access.author.name)}`,
      `git config user.email ${quote(access.author.email)}`,
      `echo "${MARKER}$(pwd)"`,
    ].join('\n')

    const result = await callSandbox(
      userId,
      sandboxId,
      'exec',
      { command: script, env: authEnv(access), timeoutMs: GIT_TIMEOUT_MS },
      { timeoutMs: GIT_TIMEOUT_MS + 10_000 },
    )
    const path = resultLine(result.stdout)
    if (result.exitCode !== 0 || !path) {
      throw new HttpError(422, 'clone_failed', `Couldn't clone ${access.fullName}: ${tail(result.stderr || result.stdout)}`)
    }
    prepared.push({ fullName: access.fullName, baseBranch: base, branch: workBranch, path, pullRequestUrl: null })
  }

  return prisma.sandbox.update({
    where: { id: sandboxId },
    data: { repos: prepared as unknown as Prisma.InputJsonValue, repoPath: workPath(prepared.map((repo) => repo.path)) },
  })
}

/** What an empty project is called: its folder, and its name where a repo's would be. */
export const PROJECT_NAME = 'project'
const PROJECT_BRANCH = 'main'

/**
 * What git leaves out of an empty project, which starts without a .gitignore:
 * folders that are always installed or built again, never written by hand.
 */
const PROJECT_IGNORED = ['node_modules', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.svelte-kit', '.turbo', '.expo', '.gradle']

/** Makes the folder it runs in a git repo with nothing in it yet, unless it is one. */
export const projectInit = [
  `[ -e .git ] || { git init --quiet . && git symbolic-ref HEAD refs/heads/${PROJECT_BRANCH}; }`,
  'EXCLUDE=$(git rev-parse --git-path info/exclude)',
  'mkdir -p "$(dirname "$EXCLUDE")"',
  `for f in ${PROJECT_IGNORED.map((name) => quote(`${name}/`)).join(' ')}; do grep -qxF "$f" "$EXCLUDE" 2>/dev/null || echo "$f" >> "$EXCLUDE"; done`,
]

/**
 * Gives it a first, empty commit where it has none, for changes to be told
 * apart from. Made without the index, so what's staged stays staged.
 */
export const projectFirstCommit =
  'git rev-parse -q --verify HEAD >/dev/null || git update-ref HEAD "$(git -c user.name=Lunal -c user.email=noreply@lunal.invalid commit-tree "$(git hash-object -w -t tree /dev/null)" -m "Initial commit")"'

/** Who commits in an empty project are by, where nothing says so yet: the user's GitHub account if it's connected. */
export const projectAuthor = async (userId: string) => {
  const author = (await commitAuthor(userId)) ?? { name: 'Lunal', email: 'noreply@lunal.invalid' }
  return [
    `git config --local user.name >/dev/null || git config user.name ${quote(author.name)}`,
    `git config --local user.email >/dev/null || git config user.email ${quote(author.email)}`,
  ]
}

/**
 * Gets an empty project into the sandbox: a folder where repos go, with git in
 * it, so files, changes and saving work as they do for a clone. Records it on
 * the sandbox.
 */
export const prepareProject = async (userId: string, sandboxId: string) => {
  const script = [
    'set -e',
    `command -v git >/dev/null 2>&1 || { echo "git not found in this sandbox." >&2; exit 127; }`,
    `mkdir -p "${WORKSPACE}/${PROJECT_NAME}" && cd "${WORKSPACE}/${PROJECT_NAME}"`,
    ...projectInit,
    projectFirstCommit,
    ...(await projectAuthor(userId)),
    `echo "${MARKER}$(pwd)"`,
  ].join('\n')
  const result = await callSandbox(userId, sandboxId, 'exec', { command: script, timeoutMs: 30_000 }, { timeoutMs: 40_000 })
  const path = resultLine(result.stdout)
  if (result.exitCode !== 0 || !path) {
    throw new HttpError(422, 'project_failed', `Couldn't make the project: ${tail(result.stderr || result.stdout)}`)
  }
  const project: SandboxRepo = {
    fullName: PROJECT_NAME,
    local: true,
    baseBranch: PROJECT_BRANCH,
    branch: PROJECT_BRANCH,
    path,
    pullRequestUrl: null,
  }
  return prisma.sandbox.update({
    where: { id: sandboxId },
    data: { repos: [project] as unknown as Prisma.InputJsonValue, repoPath: path },
  })
}

/**
 * Variables as a .env file, read back exactly by dotenv: plain when safe; else
 * in a quote the value doesn't contain (dotenv keeps those as they are); a
 * line break as \\n in double quotes, which dotenv turns back into one.
 */
export const toDotenv = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(([name, value]) => {
      if (!/[\s#"'`]/.test(value) && value) return `${name}=${value}\n`
      if (value.includes('\n')) return `${name}="${value.replaceAll('\n', '\\n')}"\n`
      const mark = ["'", '"', '`'].find((q) => !value.includes(q)) ?? '"'
      return `${name}=${mark}${value}${mark}\n`
    })
    .join('')

/** Keeps a file git shouldn't see out of it: excluded or, where the repo tracks it, its local changes ignored. */
export const keepOutOfGit = (path: string) => {
  const file = quote(path)
  const line = quote(`/${path}`)
  return [
    `if git ls-files --error-unmatch ${file} >/dev/null 2>&1; then git update-index --skip-worktree ${file};`,
    `else mkdir -p .git/info && { grep -qxF ${line} .git/info/exclude 2>/dev/null || echo ${line} >> .git/info/exclude; }; fi`,
  ].join('\n')
}

/**
 * Writes each repo's own variables to their files in its folder: the .env at
 * its root, or another path ("owner/name#core/.env"). Readable by their owner
 * only. Git never sees them: each is excluded, or, where the repo tracks that
 * file, local changes to it are ignored, so it can't be committed. The
 * content goes in the command's environment, not its text.
 */
export const writeRepoEnvFiles = async (
  userId: string,
  sandboxId: string,
  repos: SandboxRepo[],
  varsByKey: Record<string, Record<string, string>>,
) => {
  for (const [key, vars] of Object.entries(varsByKey)) {
    const split = splitRepoEnvKey(key)
    const repo = split && repos.find((r) => r.fullName.toLowerCase() === split.repo.toLowerCase())
    if (!split || !repo || !Object.keys(vars).length) continue
    const file = quote(split.path)
    const script = [
      'set -e',
      `cd ${quote(repo.path)}`,
      'umask 077',
      `mkdir -p "$(dirname ${file})"`,
      `printf %s "$LUNAL_REPO_ENV" | base64 -d > ${file}`,
      // A file that was there already keeps its old mode otherwise.
      `chmod 600 ${file}`,
      keepOutOfGit(split.path),
    ].join('\n')
    const result = await callSandbox(
      userId,
      sandboxId,
      'exec',
      { command: script, env: { LUNAL_REPO_ENV: Buffer.from(toDotenv(vars)).toString('base64') }, timeoutMs: 30_000 },
      { timeoutMs: 40_000 },
    )
    if (result.exitCode !== 0) {
      throw new HttpError(
        422,
        'env_file_failed',
        `Couldn't write ${repo.fullName}'s ${split.path}: ${tail(result.stderr || result.stdout)}`,
      )
    }
  }
}
