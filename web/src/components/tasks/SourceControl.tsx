import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IconAdd,
  IconArchive,
  IconArrowUp,
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconDownload,
  IconFolder,
  IconFolderOpen,
  IconMinus,
  IconMore,
  IconOpen,
  IconReload,
  IconRotate,
  IconSync,
  IconError,
} from '@/icons'
import { EntryIcon, TreeSkeleton } from '@/components/tasks/fileBits'
import PanelNote from '@/components/tasks/PanelNote'
import { SubRow } from '@/components/tasks/NestedMenu'
import Dialog from '@/components/ui/Dialog'
import Menu, { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import UiSpinner from '@/components/ui/Spinner'
import { changeStyle, diffTarget, type DiffSide } from '@/lib/gitStatus'
import { logGitOutput, useGitOutput } from '@/lib/gitOutput'
import { quickInput, type QuickItem } from '@/lib/quickInput'
import {
  useGitDiscard,
  useGitRun,
  useGitStage,
  useTaskGit,
  type GitCommit,
  type GitOperation,
  type GitRepoState,
  type Task,
} from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { TOUCH, useMediaQuery } from '@/lib/media'
import { toast } from '@/lib/toast'
import { confirm } from '@/components/ui/ConfirmDialog'

/*
 * The Source Control view: per repo, a toolbar and its "…" menu,
 * a commit message box, the primary button (Commit, with Amend / & Push /
 * & Sync beside it; Sync Changes while there are commits to move; Publish
 * Branch), the staged and unstaged files, and the Graph of recent commits.
 */

type Changes = Map<string, string>
type View = { tree: boolean; sort: 'name' | 'path' | 'status' }

export default function SourceControl({
  task,
  changes,
  selected,
  onOpen,
}: {
  task: Task
  changes: Changes
  selected: string | null
  onOpen: (path: string) => void
}) {
  const git = useTaskGit(task)
  const repos = git.data?.repos ?? []
  const several = repos.length > 1
  const [view, setView] = useState<View>({ tree: false, sort: 'path' })
  const [graphOpen, setGraphOpen] = useState(true)
  const [outputOpen, setOutputOpen] = useState(false)
  const graphRef = useRef<HTMLDivElement>(null)

  if (git.isLoading) return <TreeSkeleton />
  if (git.isError)
    return <PanelNote icon={<IconError />} title="Couldn't read the repo" hint={apiErrorMessage(git.error, 'Try again in a moment')} />

  const showGraph = () => {
    setGraphOpen(true)
    requestAnimationFrame(() => graphRef.current?.scrollIntoView({ block: 'nearest' }))
  }

  return (
    <div className="flex h-full flex-col text-[13px]">
      <div className="min-h-0 flex-1 overflow-auto pt-2 pb-2">
        {repos.map((repo) => (
          <RepoChanges
            key={repo.fullName}
            task={task}
            repo={repo}
            title={several ? repo.fullName : undefined}
            changes={repoChanges(changes, repo.folder)}
            selected={selected}
            onOpen={onOpen}
            view={view}
            setView={setView}
            refreshing={git.isFetching}
            onRefresh={() => void git.refetch()}
            onShowGraph={showGraph}
            onShowOutput={() => setOutputOpen(true)}
          />
        ))}
      </div>
      <div ref={graphRef} className="contents">
        <Graph repos={repos} open={graphOpen} onOpenChange={setGraphOpen} />
      </div>
      <GitOutput open={outputOpen} onClose={() => setOutputOpen(false)} />
    </div>
  )
}

/** The changes inside one repo's folder. */
const repoChanges = (changes: Changes, folder: string) =>
  folder ? new Map([...changes].filter(([path]) => path.startsWith(`${folder}/`))) : changes

const STATUS_ORDER = 'UADRM?'

/** Sorts [path, code] rows (View & Sort). */
const sorted = (files: [string, string][], sort: View['sort']) => {
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1)
  return [...files].sort(([a, x], [b, y]) =>
    sort === 'name'
      ? name(a).localeCompare(name(b)) || a.localeCompare(b)
      : sort === 'status'
        ? STATUS_ORDER.indexOf(changeStyle(x).label) - STATUS_ORDER.indexOf(changeStyle(y).label) || a.localeCompare(b)
        : a.localeCompare(b),
  )
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

function RepoChanges({
  task,
  repo,
  title,
  changes,
  selected,
  onOpen,
  view,
  setView,
  refreshing,
  onRefresh,
  onShowGraph,
  onShowOutput,
}: {
  task: Task
  repo: GitRepoState
  /** Shown with several repos. */
  title?: string
  changes: Changes
  selected: string | null
  onOpen: (path: string) => void
  view: View
  setView: (view: View) => void
  refreshing: boolean
  onRefresh: () => void
  onShowGraph: () => void
  onShowOutput: () => void
}) {
  const [message, setMessage] = useState('')
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const touch = useMediaQuery(TOUCH)
  const run = useGitRun(task.id)
  const stage = useGitStage(task.id)
  const discard = useGitDiscard(task.id)
  const busy = run.isPending
  const locked = task.status === 'RUNNING' || task.archived
  const target = repo.upstream ?? `origin/${repo.branch}`

  // Porcelain "XY": X is what's staged, Y what isn't; "??" is a new file.
  const { staged, unstaged } = useMemo(() => {
    const staged: [string, string][] = []
    const unstaged: [string, string][] = []
    for (const [path, status] of changes) {
      if (status === '??') unstaged.push([path, '??'])
      else {
        if (status[0] && status[0] !== ' ') staged.push([path, status[0]])
        if (status[1] && status[1] !== ' ') unstaged.push([path, status[1]])
      }
    }
    return { staged: sorted(staged, view.sort), unstaged: sorted(unstaged, view.sort) }
  }, [changes, view.sort])

  const failed = (what: string) => (error: unknown) => toast.error(what, { description: apiErrorMessage(error) })

  /** Runs a git operation; logs it for Git Output. Resolves with whether it worked, or the error with `quiet`. */
  const exec = async (operation: GitOperation, label: string, options: { success?: string; quiet?: boolean } = {}) => {
    try {
      const result = await run.mutateAsync({ repo: repo.fullName, operation })
      logGitOutput({ repo: repo.fullName, command: label, ok: true, output: result.output })
      if (options.success) toast.success(options.success)
      return { ok: true as const }
    } catch (error) {
      const text = apiErrorMessage(error)
      logGitOutput({ repo: repo.fullName, command: label, ok: false, output: text })
      if (!options.quiet) toast.error(`${label} failed`, { description: text })
      return { ok: false as const, error: text }
    }
  }

  // ── Commit ──
  const commit = async (amend = false, then: 'none' | 'push' | 'sync' = 'none') => {
    if (busy || locked) return
    if (!amend && !message.trim()) {
      messageRef.current?.focus()
      return toast.error('Write a commit message first.')
    }
    const label = amend ? 'Commit (Amend)' : then === 'push' ? 'Commit & Push' : then === 'sync' ? 'Commit & Sync' : 'Commit'
    const done = await exec({ op: 'commit', message, amend, then }, label, then === 'none' ? {} : { success: `Pushed to ${target}` })
    if (done.ok) setMessage('')
  }
  const addCoAuthor = async () => {
    const who = await quickInput({ placeholder: 'Co-author, as Name <email@example.com>', free: true })
    if (!who) return
    setMessage((text) => `${text.trimEnd()}${text.includes('Co-authored-by:') ? '\n' : '\n\n'}Co-authored-by: ${who}`)
  }

  // ── Files ──
  const doStage = (paths: string[], on: boolean) =>
    stage.mutate({ repo: repo.fullName, paths, stage: on }, { onError: failed(on ? "Couldn't stage" : "Couldn't unstage") })
  const doDiscard = async (files: [string, string][]) => {
    const fresh = files.filter(([, code]) => code === '??').length
    const question =
      files.length === 1
        ? fresh
          ? `Delete ${files[0]![0]}? It's a new file, so this can't be undone.`
          : `Discard the changes in ${files[0]![0]}? This can't be undone.`
        : `Discard the changes in ${plural(files.length, 'file')}${fresh ? ` (deleting ${fresh} new)` : ''}? This can't be undone.`
    if (!(await confirm({ title: question, confirmLabel: fresh && files.length === 1 ? 'Delete' : 'Discard' }))) return
    discard.mutate({ repo: repo.fullName, paths: files.map(([path]) => path) }, { onError: failed("Couldn't discard") })
  }
  const discardAll = async () => {
    const ok = await confirm({
      title: `Discard every unstaged change in ${repo.fullName}?`,
      description: "New files are deleted too. This can't be undone.",
      confirmLabel: 'Discard all',
    })
    if (ok) void exec({ op: 'discardAll' }, 'Discard All Changes')
  }

  // ── Pickers ──
  const refItems = (options: { remote?: boolean; tags?: boolean; skipCurrent?: boolean } = {}): QuickItem[] => [
    ...repo.branches
      .filter((name) => !options.skipCurrent || name !== repo.branch)
      .map((name) => ({ label: name, value: name, description: name === repo.branch ? 'Current branch' : undefined })),
    ...(options.remote ? repo.remoteBranches.map((name) => ({ label: name, value: name, description: 'Remote branch' })) : []),
    ...(options.tags ? repo.tags.map((name) => ({ label: name, value: name, description: 'Tag' })) : []),
  ]
  const stashItems = () => repo.stashes.map((text, index) => ({ label: text, value: String(index), description: `stash@{${index}}` }))
  const askName = (placeholder: string, value?: string) => quickInput({ placeholder, value, free: true })

  const createBranch = async (from?: string) => {
    const name = await askName(from ? `New branch name, from ${from}` : 'New branch name')
    if (name) await exec({ op: 'createBranch', name, from }, `Create Branch ${name}`)
  }
  const checkout = async () => {
    const ref = await quickInput({
      placeholder: 'Select a ref to checkout',
      items: [{ label: '+ Create new branch…', value: '\0new' }, ...refItems({ remote: true, tags: true, skipCurrent: true })],
    })
    if (ref === '\0new') return createBranch()
    if (ref) await exec({ op: 'checkout', ref }, `Checkout ${ref}`)
  }
  const pickRef = (placeholder: string) => quickInput({ placeholder, items: refItems({ remote: true, skipCurrent: true }) })
  const merge = async () => {
    const ref = await pickRef('Select a branch to merge from')
    if (ref) await exec({ op: 'merge', ref }, `Merge ${ref}`)
  }
  const rebase = async () => {
    const ref = await pickRef(`Select a branch to rebase "${repo.branch}" onto`)
    if (ref) await exec({ op: 'rebase', ref }, `Rebase onto ${ref}`)
  }
  const branchFrom = async () => {
    const ref = await quickInput({ placeholder: 'Select a ref to create the branch from', items: refItems({ remote: true, tags: true }) })
    if (ref) await createBranch(ref)
  }
  const renameBranch = async () => {
    const name = await askName('New branch name', repo.branch)
    if (name && name !== repo.branch) await exec({ op: 'renameBranch', name }, `Rename Branch to ${name}`)
  }
  const deleteBranch = async () => {
    const name = await quickInput({ placeholder: 'Select a branch to delete', items: refItems({ skipCurrent: true }) })
    if (!name) return
    const first = await exec({ op: 'deleteBranch', name }, `Delete Branch ${name}`, { quiet: true })
    if (first.ok) return
    if (
      /not fully merged/i.test(first.error) &&
      (await confirm({
        title: `"${name}" isn't fully merged`,
        description: 'Delete it anyway? Its commits that aren’t on another branch are lost.',
        confirmLabel: 'Delete anyway',
      }))
    )
      await exec({ op: 'deleteBranch', name, force: true }, `Delete Branch ${name} (Force)`)
    else if (!/not fully merged/i.test(first.error)) toast.error('Delete Branch failed', { description: first.error })
  }

  const stash = async (mode: 'tracked' | 'untracked' | 'staged') => {
    const text = await quickInput({ placeholder: 'Stash message (optional), Enter to stash', free: true, optional: true })
    if (text === null) return
    await exec({ op: 'stash', message: text, untracked: mode === 'untracked', staged: mode === 'staged' }, 'Stash')
  }
  const pickStash = (placeholder: string) => quickInput({ placeholder, items: stashItems() })
  const applyStash = async (pop: boolean, latest: boolean) => {
    const index = latest ? '0' : await pickStash(pop ? 'Pick a stash to pop' : 'Pick a stash to apply')
    if (index !== null) await exec({ op: 'stashApply', index: Number(index), pop }, pop ? 'Pop Stash' : 'Apply Stash')
  }
  const dropStash = async () => {
    const index = await pickStash('Pick a stash to drop')
    if (index !== null && (await confirm({ title: `Drop stash@{${index}}?`, description: "It can't be recovered.", confirmLabel: 'Drop' })))
      await exec({ op: 'stashDrop', index: Number(index) }, 'Drop Stash')
  }

  const createTag = async () => {
    const name = await askName('Tag name')
    if (!name) return
    const note = await quickInput({ placeholder: 'Tag message (optional), Enter to create', free: true, optional: true })
    if (note !== null) await exec({ op: 'createTag', name, message: note }, `Create Tag ${name}`)
  }
  const deleteTag = async () => {
    const name = await quickInput({ placeholder: 'Select a tag to delete', items: repo.tags.map((tag) => ({ label: tag, value: tag })) })
    if (name) await exec({ op: 'deleteTag', name }, `Delete Tag ${name}`)
  }
  const addRemote = async () => {
    const name = await askName('Remote name')
    const url = name && (await askName(`URL for "${name}"`))
    if (name && url) await exec({ op: 'addRemote', name, url }, `Add Remote ${name}`)
  }
  const removeRemote = async () => {
    const name = await quickInput({
      placeholder: 'Select a remote to remove',
      items: repo.remotes.map((remote) => ({ label: remote, value: remote })),
    })
    if (name && (await confirm({ title: `Remove the remote "${name}"?`, confirmLabel: 'Remove' })))
      await exec({ op: 'removeRemote', name }, `Remove Remote ${name}`)
  }

  const pull = (rebase = false) => exec({ op: 'pull', rebase }, rebase ? 'Pull (Rebase)' : 'Pull', { success: `Pulled from ${target}` })
  const push = async (force = false) => {
    if (
      force &&
      !(await confirm({
        title: `Force push "${repo.branch}"?`,
        description: "Commits on GitHub that aren't here will be lost.",
        confirmLabel: 'Force push',
      }))
    )
      return
    return exec({ op: 'push', force }, force ? 'Force Push' : 'Push', { success: `Pushed to ${target}` })
  }
  const sync = () =>
    repo.upstream
      ? exec({ op: 'sync' }, 'Sync', { success: `Synced with ${target}` })
      : exec({ op: 'push' }, 'Publish Branch', { success: `Published to ${target}` })
  const fetch = () => exec({ op: 'fetch' }, 'Fetch', { success: 'Fetched' })

  const actions = { commit, addCoAuthor, checkout, merge, rebase, createBranch, branchFrom, renameBranch, deleteBranch }
  const more = { stash, applyStash, dropStash, createTag, deleteTag, addRemote, removeRemote, pull, push, sync, fetch, discardAll }

  // An empty project is on no GitHub repo: nowhere to push to, or pull from, until it's given a remote.
  const remote = repo.remotes.length > 0
  const outgoing = remote && (repo.ahead > 0 || repo.behind > 0 || !repo.upstream)

  return (
    <Section
      title={title ?? 'Changes'}
      actions={
        <>
          {remote && (
            <ToolButton label="Pull" onClick={() => void pull()} disabled={busy || locked}>
              <IconDownload />
            </ToolButton>
          )}
          <ToolButton label="Show Commit Graph" onClick={onShowGraph}>
            <IconBranch />
          </ToolButton>
          <ToolButton label="Commit" onClick={() => void commit()} disabled={busy || locked}>
            <IconCheck />
          </ToolButton>
          <ToolButton label="Refresh" onClick={onRefresh}>
            <IconReload className={refreshing ? 'animate-spin' : ''} />
          </ToolButton>
          <MoreMenu
            repo={repo}
            disabled={locked}
            view={view}
            setView={setView}
            staged={staged.length}
            unstaged={unstaged.length}
            onStageAll={() => void exec({ op: 'stageAll' }, 'Stage All Changes')}
            onUnstageAll={() => void exec({ op: 'unstageAll' }, 'Unstage All Changes')}
            onUndoCommit={() => void exec({ op: 'undoCommit' }, 'Undo Last Commit')}
            onAbort={() => void exec({ op: 'abort' }, repo.inProgress === 'rebase' ? 'Abort Rebase' : 'Abort Merge')}
            onPushTags={() => void exec({ op: 'pushTags' }, 'Push Tags', { success: 'Pushed tags' })}
            onClearStashes={() =>
              void confirm({
                title: `Drop all ${plural(repo.stashes.length, 'stash')}?`,
                description: "They can't be recovered.",
                confirmLabel: 'Drop all',
              }).then((ok) => ok && void exec({ op: 'stashClear' }, 'Drop All Stashes'))
            }
            onShowGraph={onShowGraph}
            onShowOutput={onShowOutput}
            actions={actions}
            more={more}
          />
        </>
      }
    >
      <div className="flex flex-col gap-1.5 px-3 pt-0.5 pb-2.5">
        {repo.inProgress && (
          <div className="flex items-center gap-2 rounded-[4px] bg-wash px-2 py-1 text-[12px]">
            <span className="flex-1 text-fg-muted">
              {repo.inProgress === 'rebase' ? 'Rebase' : 'Merge'} in progress: fix conflicts, stage, then commit.
            </span>
            <button
              type="button"
              onClick={() => void exec({ op: 'abort' }, 'Abort')}
              className="font-medium text-[#3794ff] hover:underline"
            >
              Abort
            </button>
          </div>
        )}
        <textarea
          ref={messageRef}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void commit()
            }
          }}
          rows={1}
          disabled={locked}
          placeholder={touch ? 'Message' : `Message (⌘Enter to commit on "${repo.branch}")`}
          className="field-sizing-content max-h-40 min-h-[26px] w-full resize-none overflow-hidden rounded-[4px] placeholder-shown:whitespace-nowrap placeholder:text-ellipsis [&:not(:placeholder-shown)]:overflow-auto border border-border bg-wash px-2 py-[3px] text-[13px] leading-[18px] text-foreground outline-none placeholder:text-fg-faint focus:border-[#0078d4] disabled:opacity-60"
        />
        {changes.size > 0 ? (
          <div className="flex h-[26px] overflow-hidden rounded-[4px] bg-[#0078d4] text-white">
            <button
              type="button"
              onClick={() => void commit()}
              disabled={!message.trim() || busy || locked}
              title={staged.length ? `Commit the staged changes on "${repo.branch}"` : `Commit all changes on "${repo.branch}"`}
              className="flex min-w-0 flex-1 items-center justify-center gap-1.5 hover:bg-[#026ec1] disabled:opacity-50 disabled:hover:bg-transparent"
            >
              {busy ? <UiSpinner className="size-3.5" /> : <IconCheck className="size-3.5" />}
              Commit
            </button>
            <span className="my-[6px] w-px bg-white/30" />
            <Menu
              dense
              width="w-40"
              className="flex"
              trigger={(props) => (
                <button
                  type="button"
                  {...props}
                  disabled={busy || locked}
                  aria-label="More commit actions"
                  title="More Actions…"
                  className="flex h-full w-[26px] items-center justify-center hover:bg-[#026ec1] disabled:opacity-50"
                >
                  <IconChevronDown className="size-3.5" />
                </button>
              )}
            >
              <MenuItem onSelect={() => void commit()}>Commit</MenuItem>
              <MenuItem onSelect={() => void commit(true)}>Commit (Amend)</MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => void commit(false, 'push')} disabled={!remote}>
                Commit &amp; Push
              </MenuItem>
              <MenuItem onSelect={() => void commit(false, 'sync')} disabled={!repo.upstream}>
                Commit &amp; Sync
              </MenuItem>
            </Menu>
          </div>
        ) : outgoing ? (
          <PrimaryButton
            onClick={() => void sync()}
            disabled={busy || locked}
            title={
              repo.upstream
                ? `Pull ${plural(repo.behind, 'commit')} from and push ${plural(repo.ahead, 'commit')} to ${target}`
                : `Publish "${repo.branch}" to GitHub`
            }
          >
            {repo.upstream ? (
              <>
                <IconSync className={`size-3.5 ${busy ? 'animate-spin' : ''}`} />
                Sync Changes
                {repo.behind > 0 && (
                  <span className="flex items-center">
                    {repo.behind}
                    <IconArrowUp className="size-3 rotate-180" />
                  </span>
                )}
                {repo.ahead > 0 && (
                  <span className="flex items-center">
                    {repo.ahead}
                    <IconArrowUp className="size-3" />
                  </span>
                )}
              </>
            ) : (
              <>
                {busy ? <UiSpinner className="size-3.5" /> : <IconArrowUp className="size-3.5" />}
                Publish Branch
              </>
            )}
          </PrimaryButton>
        ) : null}
      </div>
      <ChangesGroup
        title="Staged Changes"
        side="staged"
        files={staged}
        view={view}
        folder={repo.folder}
        selected={selected}
        locked={locked}
        onOpen={onOpen}
        headerActions={
          <RowAction label="Unstage All Changes" onClick={() => void exec({ op: 'unstageAll' }, 'Unstage All Changes')}>
            <IconMinus />
          </RowAction>
        }
        actions={(path) => (
          <RowAction label="Unstage Changes" onClick={() => doStage([path], false)}>
            <IconMinus />
          </RowAction>
        )}
      />
      <ChangesGroup
        title="Changes"
        side="working"
        files={unstaged}
        view={view}
        folder={repo.folder}
        selected={selected}
        locked={locked}
        onOpen={onOpen}
        headerActions={
          <>
            <RowAction label="Stash All Changes" onClick={() => void exec({ op: 'stash', message: '', untracked: true }, 'Stash')}>
              <IconArchive />
            </RowAction>
            <RowAction label="Discard All Changes" onClick={discardAll}>
              <IconRotate />
            </RowAction>
            <RowAction label="Stage All Changes" onClick={() => void exec({ op: 'stageAll' }, 'Stage All Changes')}>
              <IconAdd />
            </RowAction>
          </>
        }
        actions={(path, code) => (
          <>
            <RowAction label="Discard Changes" onClick={() => doDiscard([[path, code]])}>
              <IconRotate />
            </RowAction>
            <RowAction label="Stage Changes" onClick={() => doStage([path], true)}>
              <IconAdd />
            </RowAction>
          </>
        )}
      />
    </Section>
  )
}

type Actions = Record<
  'commit' | 'addCoAuthor' | 'checkout' | 'merge' | 'rebase' | 'createBranch' | 'branchFrom' | 'renameBranch' | 'deleteBranch',
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (...args: any[]) => unknown
>

/** The "…" menu: Source Control's "More Actions". */
function MoreMenu({
  repo,
  disabled,
  view,
  setView,
  staged,
  unstaged,
  onStageAll,
  onUnstageAll,
  onUndoCommit,
  onAbort,
  onPushTags,
  onClearStashes,
  onShowGraph,
  onShowOutput,
  actions,
  more,
}: {
  repo: GitRepoState
  disabled: boolean
  view: View
  setView: (view: View) => void
  staged: number
  unstaged: number
  onStageAll: () => void
  onUnstageAll: () => void
  onUndoCommit: () => void
  onAbort: () => void
  onPushTags: () => void
  onClearStashes: () => void
  onShowGraph: () => void
  onShowOutput: () => void
  actions: Actions
  more: {
    stash: (mode: 'tracked' | 'untracked' | 'staged') => unknown
    applyStash: (pop: boolean, latest: boolean) => unknown
    dropStash: () => unknown
    createTag: () => unknown
    deleteTag: () => unknown
    addRemote: () => unknown
    removeRemote: () => unknown
    pull: (rebase?: boolean) => unknown
    push: (force?: boolean) => unknown
    sync: () => unknown
    fetch: () => unknown
    discardAll: () => unknown
  }
}) {
  const [sub, setSub] = useState<string | null>(null)
  const noStash = !repo.stashes.length
  const noRemote = !repo.remotes.length
  const check = (on: boolean) => (on ? <IconCheck className="size-3.5" /> : undefined)
  return (
    <Menu
      dense
      width="w-48"
      onOpenChange={(open) => !open && setSub(null)}
      trigger={(props) => (
        <ToolButton label="More Actions…" {...props}>
          <IconMore />
        </ToolButton>
      )}
    >
      <Item setSub={setSub} onSelect={() => setView({ ...view, tree: !view.tree })}>
        {view.tree ? 'View as List' : 'View as Tree'}
      </Item>
      <Side sub={sub} setSub={setSub} id="view" label="View & Sort">
        <MenuItem onSelect={() => setView({ ...view, tree: false })} hint={check(!view.tree)}>
          View as List
        </MenuItem>
        <MenuItem onSelect={() => setView({ ...view, tree: true })} hint={check(view.tree)}>
          View as Tree
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => setView({ ...view, sort: 'name' })} hint={check(view.sort === 'name')}>
          Sort by Name
        </MenuItem>
        <MenuItem onSelect={() => setView({ ...view, sort: 'path' })} hint={check(view.sort === 'path')}>
          Sort by Path
        </MenuItem>
        <MenuItem onSelect={() => setView({ ...view, sort: 'status' })} hint={check(view.sort === 'status')}>
          Sort by Status
        </MenuItem>
      </Side>
      <MenuSeparator />
      <Item setSub={setSub} onSelect={() => more.pull()} off={disabled || noRemote}>
        Pull
      </Item>
      <Item setSub={setSub} onSelect={() => more.push()} off={disabled || noRemote}>
        Push
      </Item>
      <Item setSub={setSub} onSelect={actions.checkout} off={disabled}>
        Checkout to…
      </Item>
      <Item setSub={setSub} onSelect={more.fetch} off={disabled || noRemote}>
        Fetch
      </Item>
      <MenuSeparator />
      <Item setSub={setSub} onSelect={actions.addCoAuthor} off={disabled}>
        Add Co-authors…
      </Item>
      <MenuSeparator />
      {!disabled && (
        <>
          <Side sub={sub} setSub={setSub} id="commit" label="Commit">
            <MenuItem onSelect={() => void actions.commit()}>Commit</MenuItem>
            <MenuItem onSelect={() => void actions.commit(true)}>Commit (Amend)</MenuItem>
            <MenuItem onSelect={() => void actions.commit(false, 'push')} disabled={noRemote}>
              Commit &amp; Push
            </MenuItem>
            <MenuItem onSelect={() => void actions.commit(false, 'sync')} disabled={!repo.upstream}>
              Commit &amp; Sync
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={onUndoCommit} disabled={!repo.commits.length}>
              Undo Last Commit
            </MenuItem>
            {repo.inProgress && <MenuItem onSelect={onAbort}>{repo.inProgress === 'rebase' ? 'Abort Rebase' : 'Abort Merge'}</MenuItem>}
          </Side>
          <Side sub={sub} setSub={setSub} id="changes" label="Changes">
            <MenuItem onSelect={onStageAll} disabled={!unstaged}>
              Stage All Changes
            </MenuItem>
            <MenuItem onSelect={onUnstageAll} disabled={!staged}>
              Unstage All Changes
            </MenuItem>
            <MenuItem onSelect={() => void more.discardAll()} disabled={!unstaged} danger>
              Discard All Changes
            </MenuItem>
          </Side>
          <Side sub={sub} setSub={setSub} id="pullpush" label="Pull, Push">
            <MenuItem onSelect={() => void more.sync()} disabled={noRemote}>
              Sync
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.pull()} disabled={!repo.upstream}>
              Pull
            </MenuItem>
            <MenuItem onSelect={() => void more.pull(true)} disabled={!repo.upstream}>
              Pull (Rebase)
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.push()} disabled={noRemote}>
              Push
            </MenuItem>
            <MenuItem onSelect={() => void more.push(true)} disabled={noRemote} danger>
              Push (Force)
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.fetch()} disabled={noRemote}>
              Fetch
            </MenuItem>
          </Side>
          <Side sub={sub} setSub={setSub} id="branch" label="Branch">
            <MenuItem onSelect={() => void actions.merge()}>Merge…</MenuItem>
            <MenuItem onSelect={() => void actions.rebase()}>Rebase Branch…</MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void actions.createBranch()}>Create Branch…</MenuItem>
            <MenuItem onSelect={() => void actions.branchFrom()}>Create Branch From…</MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void actions.renameBranch()}>Rename Branch…</MenuItem>
            <MenuItem onSelect={() => void actions.deleteBranch()} disabled={repo.branches.length < 2}>
              Delete Branch…
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.push()} disabled={!!repo.upstream || noRemote}>
              Publish Branch
            </MenuItem>
          </Side>
          <Side sub={sub} setSub={setSub} id="remote" label="Remote">
            <MenuItem onSelect={() => void more.addRemote()}>Add Remote…</MenuItem>
            <MenuItem onSelect={() => void more.removeRemote()} disabled={!repo.remotes.length}>
              Remove Remote…
            </MenuItem>
          </Side>
          <Side sub={sub} setSub={setSub} id="stash" label="Stash">
            <MenuItem onSelect={() => void more.stash('tracked')}>Stash</MenuItem>
            <MenuItem onSelect={() => void more.stash('untracked')}>Stash (Include Untracked)</MenuItem>
            <MenuItem onSelect={() => void more.stash('staged')} disabled={!staged}>
              Stash Staged
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.applyStash(false, true)} disabled={noStash}>
              Apply Latest Stash
            </MenuItem>
            <MenuItem onSelect={() => void more.applyStash(false, false)} disabled={noStash}>
              Apply Stash…
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.applyStash(true, true)} disabled={noStash}>
              Pop Latest Stash
            </MenuItem>
            <MenuItem onSelect={() => void more.applyStash(true, false)} disabled={noStash}>
              Pop Stash…
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void more.dropStash()} disabled={noStash} danger>
              Drop Stash…
            </MenuItem>
            <MenuItem onSelect={onClearStashes} disabled={noStash} danger>
              Drop All Stashes…
            </MenuItem>
          </Side>
          <Side sub={sub} setSub={setSub} id="tags" label="Tags">
            <MenuItem onSelect={() => void more.createTag()}>Create Tag</MenuItem>
            <MenuItem onSelect={() => void more.deleteTag()} disabled={!repo.tags.length}>
              Delete Tag…
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={onPushTags} disabled={!repo.tags.length || noRemote}>
              Push Tags
            </MenuItem>
          </Side>
          <MenuSeparator />
        </>
      )}
      <Item setSub={setSub} onSelect={onShowGraph}>
        Show Commit Graph
      </Item>
      <MenuSeparator />
      <Item setSub={setSub} onSelect={onShowOutput}>
        Show Git Output
      </Item>
    </Menu>
  )
}

/** A "…" menu row; pointing at it closes any open side list. */
function Item({
  setSub,
  onSelect,
  off,
  children,
}: {
  setSub: (id: string | null) => void
  onSelect: () => unknown
  off?: boolean
  children: ReactNode
}) {
  return (
    <div onMouseEnter={() => setSub(null)}>
      <MenuItem onSelect={() => void onSelect()} disabled={off}>
        {children}
      </MenuItem>
    </div>
  )
}

/** A "…" menu row with a side list. */
function Side({
  id,
  label,
  sub,
  setSub,
  children,
}: {
  id: string
  label: string
  sub: string | null
  setSub: (id: string | null) => void
  children: ReactNode
}) {
  return (
    <SubRow dense label={label} width="w-52" open={sub === id} onOpen={() => setSub(id)} onClose={() => setSub(null)}>
      {children}
    </SubRow>
  )
}

/** A toolbar icon button in a view header. */
function ToolButton({
  label,
  onClick,
  disabled,
  children,
  ...rest
}: {
  label: string
  onClick: (event: React.MouseEvent<HTMLElement>) => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        onClick(event)
      }}
      disabled={disabled}
      {...rest}
      className="flex size-[22px] shrink-0 items-center justify-center rounded-[4px] text-fg-muted hover:bg-wash-strong hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent [&>svg]:size-4"
    >
      {children}
    </button>
  )
}

/** The button blue. */
function PrimaryButton({
  onClick,
  disabled,
  title,
  children,
}: {
  onClick: () => void
  disabled?: boolean
  title?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[4px] bg-[#0078d4] text-[13px] text-white hover:bg-[#026ec1] disabled:opacity-50 disabled:hover:bg-[#0078d4]"
    >
      {children}
    </button>
  )
}

/** A collapsible view header ("Changes", "Graph"), with its toolbar on the right. */
function Section({
  title,
  actions,
  open: controlled,
  onOpenChange,
  children,
  className,
  sticky,
}: {
  title: string
  actions?: ReactNode
  /** The header stays at the top while the section scrolls. */
  sticky?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
  className?: string
}) {
  const [own, setOwn] = useState(true)
  const open = controlled ?? own
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setOwn(next))
  return (
    <section className={className}>
      <div className={`flex h-[26px] items-center pr-2 ${sticky ? 'sticky top-0 z-10 bg-background' : ''}`}>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex h-full min-w-0 flex-1 items-center gap-1 px-1.5 text-[13px] font-semibold text-foreground focus-visible:outline-offset-[-2px]"
        >
          <IconChevronRight className={`size-4 shrink-0 text-fg-muted ${open ? 'rotate-90' : ''}`} />
          <span className="truncate">{title}</span>
        </button>
        {open && actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
      </div>
      {open && children}
    </section>
  )
}

/** An icon button that shows on a row while it's hovered (inline actions). */
function RowAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
      className="flex size-[22px] shrink-0 items-center justify-center rounded-[4px] text-fg-muted hover:bg-wash-strong hover:text-foreground [&>svg]:size-4"
    >
      {children}
    </button>
  )
}

type Row = { kind: 'file'; path: string; code: string; depth: number } | { kind: 'folder'; path: string; name: string; depth: number }

/** The files as tree rows: folders (inside the repo) before files, open unless collapsed. */
const treeRows = (files: [string, string][], folder: string, collapsed: Set<string>): Row[] => {
  type Node = { folders: Map<string, Node>; files: [string, string][] }
  const root: Node = { folders: new Map(), files: [] }
  for (const [path, code] of files) {
    const inside = folder ? path.slice(folder.length + 1) : path
    const parts = inside.split('/').slice(0, -1)
    let node = root
    for (const part of parts) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), files: [] })
      node = node.folders.get(part)!
    }
    node.files.push([path, code])
  }
  const rows: Row[] = []
  const walk = (node: Node, prefix: string, depth: number) => {
    for (const [name, child] of [...node.folders].sort(([a], [b]) => a.localeCompare(b))) {
      // A chain of single folders shows as one row ("src/lib").
      let label = name
      let inner = child
      let path = prefix ? `${prefix}/${name}` : name
      while (inner.folders.size === 1 && !inner.files.length) {
        const [next, nextNode] = [...inner.folders][0]!
        label = `${label}/${next}`
        path = `${path}/${next}`
        inner = nextNode
      }
      rows.push({ kind: 'folder', path, name: label, depth })
      if (!collapsed.has(path)) walk(inner, path, depth + 1)
    }
    for (const [path, code] of node.files) rows.push({ kind: 'file', path, code, depth })
  }
  walk(root, '', 0)
  return rows
}

/**
 * A group of changed files ("Staged Changes", "Changes"): a header with the
 * count and actions for all of them, then a row per file with its actions,
 * as a list or a tree.
 */
function ChangesGroup({
  title,
  side,
  files,
  view,
  folder,
  selected,
  locked,
  onOpen,
  headerActions,
  actions,
}: {
  title: string
  /** Which diff a row opens. */
  side: DiffSide
  /** [path, status code], already sorted. */
  files: [string, string][]
  view: View
  /** The repo's folder, left out of tree paths. */
  folder: string
  selected: string | null
  locked: boolean
  onOpen: (path: string) => void
  headerActions: ReactNode
  actions: (path: string, code: string) => ReactNode
}) {
  const [open, setOpen] = useState(true)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const rows: Row[] = useMemo(
    () => (view.tree ? treeRows(files, folder, collapsed) : files.map(([path, code]) => ({ kind: 'file', path, code, depth: 0 }))),
    [files, view.tree, folder, collapsed],
  )
  if (!files.length) return null

  const toggleFolder = (path: string) =>
    setCollapsed((set) => {
      const next = new Set(set)
      if (!next.delete(path)) next.add(path)
      return next
    })

  return (
    <div>
      <div className="group/header flex h-[22px] items-center pr-2 pl-3 hover:bg-wash">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex h-full min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-offset-[-2px]"
        >
          <IconChevronRight className={`size-4 shrink-0 text-fg-muted ${open ? 'rotate-90' : ''}`} />
          <span className="truncate">{title}</span>
        </button>
        {!locked && <span className="hidden items-center group-hover/header:flex touch:flex">{headerActions}</span>}
        <span className="ml-1 min-w-[18px] rounded-full bg-wash-strong px-1.5 text-center text-[11px] leading-[18px] tabular-nums">
          {files.length}
        </span>
      </div>
      {open && (
        <ul role="list">
          {rows.map((row) => {
            const indent = { paddingLeft: `${view.tree ? 32 + row.depth * 8 : 32}px` }
            if (row.kind === 'folder') {
              const shut = collapsed.has(row.path)
              return (
                <li key={`d:${row.path}`}>
                  <button
                    type="button"
                    onClick={() => toggleFolder(row.path)}
                    aria-expanded={!shut}
                    style={{ paddingLeft: `${16 + row.depth * 8}px` }}
                    className="flex h-[22px] w-full items-center gap-1 pr-2 text-left hover:bg-wash focus-visible:outline-offset-[-2px]"
                  >
                    <IconChevronRight className={`size-4 shrink-0 text-fg-muted ${shut ? '' : 'rotate-90'}`} />
                    {shut ? (
                      <IconFolder className="size-4 shrink-0 text-fg-muted" />
                    ) : (
                      <IconFolderOpen className="size-4 shrink-0 text-fg-muted" />
                    )}
                    <span className="truncate">{row.name}</span>
                  </button>
                </li>
              )
            }
            const style = changeStyle(row.code)
            const slash = row.path.lastIndexOf('/')
            const name = row.path.slice(slash + 1)
            const deleted = style.label === 'D'
            const target = diffTarget(row.path, side)
            const current = target === selected
            return (
              <li
                key={row.path}
                style={indent}
                className={`group/row flex h-[22px] items-center pr-2 ${current ? 'bg-wash-strong' : 'hover:bg-wash'}`}
                title={`${row.path} • ${style.title}`}
              >
                <button
                  type="button"
                  onClick={() => onOpen(target)}
                  aria-current={current || undefined}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-offset-[-2px]"
                >
                  <EntryIcon name={name} />
                  <span className={`shrink-0 truncate ${style.className} ${deleted ? 'line-through' : ''}`}>{name}</span>
                  {!view.tree && (
                    <span className="min-w-0 flex-1 truncate text-[12px] text-fg-faint">{slash > 0 ? row.path.slice(0, slash) : ''}</span>
                  )}
                </button>
                <span className="hidden items-center group-hover/row:flex touch:flex">
                  {!deleted && (
                    <RowAction label="Open File" onClick={() => onOpen(row.path)}>
                      <IconOpen />
                    </RowAction>
                  )}
                  {!locked && actions(row.path, row.code)}
                </span>
                <span className={`ml-1 w-3 shrink-0 text-center text-[12px] font-semibold ${style.className}`}>{style.label}</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** The Git output: what each git operation said. */
function GitOutput({ open, onClose }: { open: boolean; onClose: () => void }) {
  const entries = useGitOutput()
  return (
    <Dialog open={open} onClose={onClose} title="Git Output" width="lg">
      {entries.length ? (
        <pre className="max-h-[60vh] overflow-auto font-mono text-[12px] leading-5 whitespace-pre-wrap">
          {entries.map((entry) => (
            <div key={entry.at + entry.command} className="mb-2">
              <span className="text-fg-subtle">{new Date(entry.at).toLocaleTimeString()} </span>
              <span className={entry.ok ? 'text-foreground' : 'text-danger'}>
                {entry.command} · {entry.repo}
                {entry.ok ? '' : ' (failed)'}
              </span>
              {entry.output && <div className="text-fg-muted">{entry.output}</div>}
            </div>
          ))}
        </pre>
      ) : (
        <p className="text-[13px] text-fg-muted">Nothing yet: git's output shows here as you pull, push, commit and so on.</p>
      )}
    </Dialog>
  )
}

/** Recent commits, newest first, on a line: unpushed ones blue, pushed ones purple. */
function Graph({ repos, open, onOpenChange }: { repos: GitRepoState[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  // With several repos, each one's commits fold away under its name.
  const [shut, setShut] = useState<Set<string>>(() => new Set())
  const toggle = (name: string) =>
    setShut((set) => {
      const next = new Set(set)
      if (!next.delete(name)) next.add(name)
      return next
    })
  return (
    <Section
      title="Graph"
      sticky
      open={open}
      onOpenChange={onOpenChange}
      className="max-h-[45%] shrink-0 overflow-auto border-t border-border pb-1"
    >
      {repos.map((repo) => (
        <div key={repo.fullName}>
          {repos.length > 1 && (
            <button
              type="button"
              onClick={() => toggle(repo.fullName)}
              aria-expanded={!shut.has(repo.fullName)}
              title={repo.fullName}
              className="sticky top-[26px] z-[5] mb-0.5 flex h-[25px] w-full min-w-0 items-center gap-1 bg-background px-2 text-left text-[12.5px] font-semibold text-fg-muted hover:text-foreground focus-visible:outline-offset-[-2px]"
            >
              <IconChevronRight className={`size-3.5 shrink-0 ${shut.has(repo.fullName) ? '' : 'rotate-90'}`} />
              <span className="truncate">{repo.fullName}</span>
            </button>
          )}
          <ol hidden={repos.length > 1 && shut.has(repo.fullName)}>
            {repo.ahead > 0 && (
              <GraphRow dot="outgoing" first>
                <span className="truncate">Outgoing Changes</span>
                <span className="shrink-0 text-fg-subtle">{repo.branch}</span>
              </GraphRow>
            )}
            {repo.commits.map((commit, index) => (
              <CommitRow
                key={commit.hash}
                commit={commit}
                head={index === 0}
                pushed={index >= repo.ahead}
                first={index === 0 && repo.ahead === 0}
                last={index === repo.commits.length - 1}
              />
            ))}
          </ol>
        </div>
      ))}
    </Section>
  )
}

function CommitRow({
  commit,
  head,
  pushed,
  first,
  last,
}: {
  commit: GitCommit
  head: boolean
  pushed: boolean
  first: boolean
  last: boolean
}) {
  const when = new Date(commit.time * 1000).toLocaleString()
  return (
    <GraphRow
      dot={head ? 'head' : pushed ? 'pushed' : 'local'}
      first={first}
      last={last}
      title={`${commit.short} · ${commit.author} · ${when}\n\n${commit.subject}`}
    >
      <span className={`min-w-0 truncate ${head ? 'font-semibold' : ''}`}>{commit.subject}</span>
      {commit.refs.map((ref) => (
        <RefBadge key={ref} name={ref} />
      ))}
      {!commit.refs.length && <span className="min-w-0 shrink truncate text-fg-subtle">{commit.author}</span>}
    </GraphRow>
  )
}

/** Unpushed commits blue, pushed ones (and remote branches) purple. */
const DOTS = {
  local: 'size-2 bg-info',
  pushed: 'size-2 bg-[#a371f7]',
  head: 'size-2.5 border-2 border-info bg-background',
  outgoing: 'size-2.5 border border-dashed border-info bg-background',
} as const

function GraphRow({
  dot,
  first,
  last,
  title,
  children,
}: {
  dot: keyof typeof DOTS
  first?: boolean
  last?: boolean
  title?: string
  children: ReactNode
}) {
  const line = dot === 'pushed' ? 'bg-[#a371f7]' : 'bg-info'
  return (
    <li className="flex h-[22px] items-center gap-2 pr-3 pl-3 hover:bg-wash" title={title}>
      <span className="relative flex h-full w-3 shrink-0 justify-center">
        {/* The line through the dots: from the row above, down to the next. */}
        <span className={`absolute w-px ${line} ${first ? 'top-1/2' : 'top-0'} ${last ? 'bottom-1/2' : 'bottom-0'}`} />
        <span className={`relative self-center rounded-full ${DOTS[dot]}`} />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{children}</span>
    </li>
  )
}

/** A branch or tag on a commit: local branches blue, remote ones purple. */
function RefBadge({ name }: { name: string }) {
  const label = name.replace(/^HEAD -> /, '').replace(/^tag: /, '')
  if (label === 'HEAD' || label.endsWith('/HEAD')) return null
  const remote = label.startsWith('origin/')
  return (
    <span
      className={`shrink-0 truncate rounded-full px-1.5 text-[11px] leading-4 font-medium text-white ${remote ? 'bg-[#a371f7]' : 'bg-info'}`}
      title={name}
    >
      {label}
    </span>
  )
}
