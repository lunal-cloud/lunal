import { router, Stack } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import * as Clipboard from 'expo-clipboard'
import { type ReactNode, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, type TextInputInstance, View } from 'react-native'
import type { KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller'
import EmptyState from '@/components/EmptyState'
import HideKeyboard from '@/components/HideKeyboard'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import LoadFailed from '@/components/LoadFailed'
import { SkeletonRows } from '@/components/Motion'
import Page from '@/components/Page'
import { type Choice, type PickerPage, usePicker } from '@/components/Picker'
import { promptText, showActions } from '@/components/Sheet'
import FileIcon from '@/components/tasks/FileIcon'
import WithSandbox, { isLocked } from '@/components/tasks/WithSandbox'
import { Text, TextInput } from '@/components/Text'
import { useRefresh } from '@/hooks/useRefresh'
import {
  type GitCommit,
  type GitOperation,
  type GitRepoState,
  type Task,
  useGitDiscard,
  useGitRun,
  useGitStage,
  useOpenTaskPullRequest,
  useTaskChanges,
  useTaskGit,
} from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/api'
import { type Changed, type ChangesView, sortChanges, treeRows } from '@/lib/changeRows'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { logGitOutput, useGitOutput } from '@/lib/gitOutput'
import { changeStyle } from '@/lib/gitStatus'
import { noFocusRing, useColors } from '@/lib/theme'

/** Source control's own colors, as web's: the button blue, and purple for what's on GitHub. */
const BLUE = '#0078d4'
const LINK = '#3794ff'
const PUSHED = '#a371f7'

/**
 * Changes, as web's Source Control panel: per repo a toolbar and its ⋯ menu, the
 * commit message, the blue button (Commit, or Sync Changes / Publish Branch), the
 * staged and unstaged files, then the Graph of recent commits. Edge to edge.
 */
export default function ChangesScreen() {
  return <WithSandbox>{(task) => <Changes task={task} />}</WithSandbox>
}

function Changes({ task }: { task: Task }) {
  const { changes, root } = useTaskChanges(task)
  const git = useTaskGit(task)
  const refresh = useRefresh(root.refetch, git.refetch)
  const [view, setView] = useState<ChangesView>({ tree: false, sort: 'path' })
  const [graphOpen, setGraphOpen] = useState(true)
  const scroll = useRef<KeyboardAwareScrollViewRef>(null)
  const graphAt = useRef(0)
  const repos = git.data?.repos ?? []
  const reload = () => void Promise.all([root.refetch(), git.refetch()])
  const failed = (!root.data && root.error) || (!git.data && git.error)

  // Nothing is read until the work is in the sandbox.
  if (!task.sandbox?.workPath)
    return (
      <EmptyState ios="arrow.triangle.branch" md="account_tree" title="No changes yet" line="They're here once the sandbox is ready." />
    )
  if (failed)
    return <LoadFailed title="Couldn't read the changes" error={failed} retrying={root.isFetching || git.isFetching} onRetry={reload} />
  if (!root.data || !git.data) {
    return (
      <Page>
        <SkeletonRows />
      </Page>
    )
  }
  if (!repos.length)
    return (
      <EmptyState ios="arrow.triangle.branch" md="account_tree" title="No changes yet" line="They're here once the sandbox is ready." />
    )
  return (
    <>
      <PullRequestButton task={task} repos={repos} changed={changes.size > 0} />
      <Page ref={scroll} refreshControl={refresh} style={styles.page}>
        {repos.map((repo) => (
          <Repo
            key={repo.fullName}
            task={task}
            repo={repo}
            title={repos.length > 1 ? repo.fullName : 'Changes'}
            changes={changes}
            view={view}
            setView={setView}
            refreshing={git.isFetching || root.isFetching}
            onRefresh={reload}
            onShowGraph={() => {
              setGraphOpen(true)
              scroll.current?.scrollTo({ y: graphAt.current, animated: true })
            }}
          />
        ))}
        <View onLayout={(event) => (graphAt.current = event.nativeEvent.layout.y)}>
          <Graph repos={repos} open={graphOpen} onToggle={() => setGraphOpen(!graphOpen)} />
        </View>
      </Page>
    </>
  )
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** A line's fold: a chevron, turned down while open, and what it folds. */
function Fold({ open, onPress, children, label }: { open: boolean; onPress: () => void; children: ReactNode; label: string }) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={({ pressed }) => [styles.fold, pressed && { opacity: 0.6 }]}
    >
      <View style={styles.chevron}>
        <Icon ios={open ? 'chevron.down' : 'chevron.right'} md={open ? 'expand_more' : 'chevron_right'} size={12} color={c.fgMuted} />
      </View>
      {children}
    </Pressable>
  )
}

function Repo({
  task,
  repo,
  title,
  changes,
  view,
  setView,
  refreshing,
  onRefresh,
  onShowGraph,
}: {
  task: Task
  repo: GitRepoState
  title: string
  changes: Map<string, string>
  view: ChangesView
  setView: (view: ChangesView) => void
  refreshing: boolean
  onRefresh: () => void
  onShowGraph: () => void
}) {
  const c = useColors()
  const [open, setOpen] = useState(true)
  const [message, setMessage] = useState('')
  const [focused, setFocused] = useState(false)
  const field = useRef<TextInputInstance>(null)
  const run = useGitRun(task.id)
  const stage = useGitStage(task.id)
  const discard = useGitDiscard(task.id)
  const busy = run.isPending
  const locked = isLocked(task)

  // Porcelain "XY": X is what's staged, Y what isn't; "??" is a new file.
  const { staged, unstaged } = useMemo(() => {
    const staged: Changed[] = []
    const unstaged: Changed[] = []
    for (const [path, status] of changes) {
      if (repo.folder && !path.startsWith(`${repo.folder}/`)) continue
      if (status === '??') unstaged.push({ path, code: '??' })
      else {
        if (status[0] && status[0] !== ' ') staged.push({ path, code: status[0] })
        if (status[1] && status[1] !== ' ') unstaged.push({ path, code: status[1] })
      }
    }
    return { staged: sortChanges(staged, view.sort), unstaged: sortChanges(unstaged, view.sort) }
  }, [changes, repo.folder, view.sort])

  const failed = (what: string) => (error: unknown) => {
    haptics.error()
    notify(what, apiErrorMessage(error))
  }
  /** Runs a git operation, logged for Git Output; the error's text when it fails, null when it worked. */
  const exec = async (operation: GitOperation, name: string, quiet = false): Promise<string | null> => {
    try {
      const { output } = await run.mutateAsync({ repo: repo.fullName, operation })
      logGitOutput({ repo: repo.fullName, command: name, ok: true, output })
      haptics.success()
      return null
    } catch (error) {
      const text = apiErrorMessage(error)
      logGitOutput({ repo: repo.fullName, command: name, ok: false, output: text })
      if (!quiet) failed(`${name} failed`)(error)
      return text
    }
  }

  const commit = async (then: 'none' | 'push' | 'sync' = 'none', amend = false) => {
    if (busy || locked) return
    if (!amend && !message.trim()) {
      field.current?.focus()
      return notify('Write a commit message first')
    }
    const name = amend ? 'Commit (Amend)' : then === 'push' ? 'Commit & Push' : then === 'sync' ? 'Commit & Sync' : 'Commit'
    if ((await exec({ op: 'commit', message, amend, then }, name)) === null) setMessage('')
  }
  const addCoAuthor = async () => {
    const who = (await promptText('Co-author, as Name <email@example.com>', '', 'Add'))?.trim()
    if (who) setMessage((text) => `${text.trimEnd()}${text.includes('Co-authored-by:') ? '\n' : '\n\n'}Co-authored-by: ${who}`)
  }
  const drop = async (file: Changed) => {
    const fresh = file.code === '??'
    const title = fresh ? `Delete ${file.path}?` : `Discard the changes in ${file.path}?`
    if (
      !(await confirmDestructive(
        title,
        fresh ? "It's a new file, so this can't be undone." : "This can't be undone.",
        fresh ? 'Delete' : 'Discard',
      ))
    )
      return
    discard.mutate({ repo: repo.fullName, paths: [file.path] }, { onError: failed("Couldn't discard") })
  }
  const discardAll = async () => {
    if (
      await confirmDestructive(
        `Discard every unstaged change in ${repo.fullName}?`,
        "New files are deleted too. This can't be undone.",
        'Discard all',
      )
    )
      await exec({ op: 'discardAll' }, 'Discard All Changes')
  }
  const setStaged = (files: Changed[], on: boolean) =>
    // Core takes 1000 paths at most.
    files.length > 1000
      ? void exec({ op: on ? 'stageAll' : 'unstageAll' }, on ? 'Stage All Changes' : 'Unstage All Changes')
      : stage.mutate(
          { repo: repo.fullName, paths: files.map((file) => file.path), stage: on },
          { onError: failed(on ? "Couldn't stage" : "Couldn't unstage") },
        )

  const menu = useGitMenu({
    repo,
    locked,
    view,
    setView,
    addCoAuthor,
    discardAll,
    busy,
    staged: staged.length,
    unstaged: unstaged.length,
    exec,
    commit,
  })
  // An empty project is on no GitHub repo: nowhere to push to, or pull from, until it's given a remote.
  const remote = repo.remotes.length > 0
  const moves = remote && (repo.ahead > 0 || repo.behind > 0 || !repo.upstream)
  const dirty = staged.length + unstaged.length > 0
  const off = busy || locked

  return (
    <View>
      <View style={styles.head}>
        <Fold open={open} onPress={() => setOpen(!open)} label={title}>
          <Text numberOfLines={1} style={[styles.title, { color: c.foreground }]}>
            {title}
          </Text>
        </Fold>
        {open && (
          <>
            {remote && (
              <IconButton
                label="Pull"
                ios="arrow.down.to.line"
                md="download"
                size={17}
                disabled={off || !repo.upstream}
                onPress={() => void exec({ op: 'pull' }, 'Pull')}
              />
            )}
            <IconButton label="Show commit graph" ios="arrow.triangle.branch" md="account_tree" size={17} onPress={onShowGraph} />
            <IconButton label="Commit" ios="checkmark" md="check" size={17} disabled={off} onPress={() => void commit()} />
            <IconButton label="Refresh" ios="arrow.clockwise" md="refresh" size={17} loading={refreshing} onPress={onRefresh} />
            <IconButton label={`More git actions for ${repo.fullName}`} ios="ellipsis" md="more_horiz" size={17} onPress={() => menu()} />
          </>
        )}
      </View>
      {open && (
        <>
          <View style={styles.commit}>
            {repo.inProgress && !locked && (
              <View style={[styles.progress, { backgroundColor: c.wash }]}>
                <Text style={[styles.progressText, { color: c.fgMuted }]}>
                  {repo.inProgress === 'rebase' ? 'Rebase' : 'Merge'} in progress: fix conflicts, stage, then commit.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={12}
                  disabled={busy}
                  onPress={() => void exec({ op: 'abort' }, repo.inProgress === 'rebase' ? 'Abort Rebase' : 'Abort Merge')}
                >
                  <Text style={styles.abort}>Abort</Text>
                </Pressable>
              </View>
            )}
            <View style={[styles.field, { backgroundColor: c.wash, borderColor: focused ? BLUE : c.border }, locked && { opacity: 0.6 }]}>
              <TextInput
                ref={field}
                accessibilityLabel="Commit message"
                value={message}
                onChangeText={setMessage}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                editable={!locked}
                placeholder={
                  task.archived ? 'This task is archived' : locked ? 'Commit once the agent stops' : `Message (commit on “${repo.branch}”)`
                }
                placeholderTextColor={c.fgFaint}
                multiline
                autoCapitalize="sentences"
                style={[styles.message, { color: c.foreground }]}
              />
              <HideKeyboard />
            </View>
            {dirty ? (
              <View style={[styles.blue, (off || !message.trim()) && styles.off]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: off || !message.trim(), busy }}
                  accessibilityHint={staged.length ? 'Commits what is staged' : 'Commits every change'}
                  disabled={off || !message.trim()}
                  onPress={() => void commit()}
                  style={({ pressed }) => [styles.blueMain, pressed && styles.pressed]}
                >
                  {busy ? <ActivityIndicator size="small" color="#fff" /> : <Icon ios="checkmark" md="check" size={15} color="#fff" />}
                  <Text style={styles.blueText}>Commit</Text>
                </Pressable>
                <View style={styles.split} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="More commit actions"
                  disabled={off}
                  onPress={() =>
                    showActions('Commit', [
                      { label: 'Commit', onPress: () => void commit() },
                      { label: 'Commit (Amend)', disabled: !repo.commits.length, onPress: () => void commit('none', true) },
                      { label: 'Commit & Push', separated: true, disabled: !remote, onPress: () => void commit('push') },
                      { label: 'Commit & Sync', disabled: !repo.upstream, onPress: () => void commit('sync') },
                    ])
                  }
                  style={({ pressed }) => [styles.blueMore, pressed && styles.pressed]}
                >
                  <Icon ios="chevron.down" md="expand_more" size={13} color="#fff" />
                </Pressable>
              </View>
            ) : moves ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: off, busy }}
                accessibilityLabel={repo.upstream ? `Sync changes: ${repo.behind} to pull, ${repo.ahead} to push` : 'Publish branch'}
                disabled={off}
                onPress={() => void (repo.upstream ? exec({ op: 'sync' }, 'Sync') : exec({ op: 'push' }, 'Publish Branch'))}
                style={({ pressed }) => [styles.blue, styles.blueAlone, off && styles.off, pressed && styles.pressed]}
              >
                {busy ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Icon
                    ios={repo.upstream ? 'arrow.triangle.2.circlepath' : 'arrow.up'}
                    md={repo.upstream ? 'sync' : 'arrow_upward'}
                    size={15}
                    color="#fff"
                  />
                )}
                <Text style={styles.blueText}>
                  {repo.upstream
                    ? ['Sync Changes', repo.behind > 0 && `${repo.behind}↓`, repo.ahead > 0 && `${repo.ahead}↑`].filter(Boolean).join(' ')
                    : 'Publish Branch'}
                </Text>
              </Pressable>
            ) : (
              <Text style={[styles.nothing, { color: c.fgFaint }]}>No changes</Text>
            )}
          </View>
          <Group
            title="Staged Changes"
            side="staged"
            files={staged}
            view={view}
            folder={repo.folder}
            locked={locked}
            taskId={task.id}
            onToggle={(file) => void setStaged([file], false)}
            actions={
              <IconButton label="Unstage all changes" ios="minus" md="remove" size={16} onPress={() => void setStaged(staged, false)} />
            }
          />
          <Group
            title="Changes"
            side="working"
            files={unstaged}
            view={view}
            folder={repo.folder}
            locked={locked}
            taskId={task.id}
            onToggle={(file) => void setStaged([file], true)}
            onDiscard={(file) => void drop(file)}
            actions={
              <>
                <IconButton
                  label="Stash all changes"
                  ios="archivebox"
                  md="archive"
                  size={16}
                  disabled={busy}
                  onPress={() => void exec({ op: 'stash', message: '', untracked: true }, 'Stash')}
                />
                <IconButton
                  label="Discard all changes"
                  ios="arrow.uturn.backward"
                  md="undo"
                  size={16}
                  disabled={busy}
                  onPress={() => void discardAll()}
                />
                <IconButton label="Stage all changes" ios="plus" md="add" size={16} onPress={() => void setStaged(unstaged, true)} />
              </>
            }
          />
        </>
      )}
    </View>
  )
}

const PAGE = 80

/** A group of changed files: its count and what's done to all of them, then a line per file, as a list or a tree. */
function Group({
  title,
  side,
  files,
  view,
  folder,
  locked,
  taskId,
  actions,
  onToggle,
  onDiscard,
}: {
  title: string
  side: 'staged' | 'working'
  files: Changed[]
  view: ChangesView
  /** The repo's folder, left out of the paths. */
  folder: string
  locked: boolean
  taskId: string
  actions: ReactNode
  onToggle: (file: Changed) => void
  onDiscard?: (file: Changed) => void
}) {
  const c = useColors()
  const [open, setOpen] = useState(true)
  const [shown, setShown] = useState(PAGE)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const rows = useMemo(
    () => (view.tree ? treeRows(files, folder, collapsed) : files.map((file) => ({ kind: 'file' as const, ...file, depth: 0 }))),
    [files, view.tree, folder, collapsed],
  )
  if (!files.length) return null
  const toggleFolder = (path: string) =>
    setCollapsed((set) => {
      const next = new Set(set)
      if (!next.delete(path)) next.add(path)
      return next
    })
  const options = (file: Changed) => {
    haptics.press()
    showActions(file.path, [
      ...(file.code === 'D'
        ? []
        : [
            {
              label: 'Open file',
              icon: <Icon ios="doc" md="description" color={c.fgMuted} />,
              onPress: () => router.push({ pathname: '/tasks/[id]/file', params: { id: taskId, path: file.path } }),
            },
          ]),
      ...(locked
        ? []
        : [
            {
              label: side === 'staged' ? 'Unstage' : 'Stage',
              icon: <Icon ios={side === 'staged' ? 'minus' : 'plus'} md={side === 'staged' ? 'remove' : 'add'} color={c.fgMuted} />,
              onPress: () => onToggle(file),
            },
          ]),
      ...(locked || !onDiscard
        ? []
        : [
            {
              label: file.code === '??' ? 'Delete' : 'Discard changes',
              icon: <Icon ios="arrow.uturn.backward" md="undo" color={c.danger} />,
              destructive: true,
              separated: true,
              onPress: () => onDiscard(file),
            },
          ]),
    ])
  }
  return (
    <View>
      <View style={styles.groupHead}>
        <Fold open={open} onPress={() => setOpen(!open)} label={`${title}, ${plural(files.length, 'file')}`}>
          <Text numberOfLines={1} style={[styles.groupTitle, { color: c.foreground }]}>
            {title}
          </Text>
        </Fold>
        {!locked && actions}
        <View style={[styles.count, { backgroundColor: c.washStrong }]}>
          <Text style={[styles.countText, { color: c.foreground }]}>{files.length}</Text>
        </View>
      </View>
      {open &&
        rows.slice(0, shown).map((row) => {
          const indent = { paddingLeft: 30 + row.depth * 12 }
          if (row.kind === 'folder') {
            const shut = collapsed.has(row.path)
            return (
              <Pressable
                key={`d:${row.path}`}
                accessibilityRole="button"
                accessibilityState={{ expanded: !shut }}
                onPress={() => toggleFolder(row.path)}
                style={({ pressed }) => [
                  styles.file,
                  styles.folderRow,
                  { paddingLeft: 12 + row.depth * 12 },
                  pressed && { backgroundColor: c.wash },
                ]}
              >
                <View style={styles.chevron}>
                  <Icon
                    ios={shut ? 'chevron.right' : 'chevron.down'}
                    md={shut ? 'chevron_right' : 'expand_more'}
                    size={11}
                    color={c.fgMuted}
                  />
                </View>
                <Icon ios="folder" md={shut ? 'folder' : 'folder_open'} size={17} color={c.fgMuted} />
                <Text numberOfLines={1} style={[styles.name, { color: c.foreground }]}>
                  {row.name}
                </Text>
              </Pressable>
            )
          }
          const style = changeStyle(row.code)
          const inside = folder ? row.path.slice(folder.length + 1) : row.path
          const slash = inside.lastIndexOf('/')
          const name = inside.slice(slash + 1)
          return (
            <View key={row.path} style={styles.file}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${inside}, ${style.title}`}
                onPress={() => router.push({ pathname: '/tasks/[id]/diff', params: { id: taskId, path: row.path, side } })}
                onLongPress={() => options(row)}
                style={({ pressed }) => [styles.fileOpen, indent, pressed && { backgroundColor: c.wash }]}
              >
                <FileIcon name={name} />
                <Text numberOfLines={1} style={[styles.name, { color: c[style.color] }, style.label === 'D' && styles.gone]}>
                  {name}
                </Text>
                <Text numberOfLines={1} style={[styles.folder, { color: c.fgFaint }]}>
                  {!view.tree && slash > 0 ? inside.slice(0, slash) : ''}
                </Text>
              </Pressable>
              {!locked && (
                <View style={styles.fileActions}>
                  {onDiscard && (
                    <IconButton
                      label={`${row.code === '??' ? 'Delete' : 'Discard changes in'} ${inside}`}
                      ios="arrow.uturn.backward"
                      md="undo"
                      size={15}
                      onPress={() => onDiscard(row)}
                    />
                  )}
                  <IconButton
                    label={`${side === 'staged' ? 'Unstage' : 'Stage'} ${inside}`}
                    ios={side === 'staged' ? 'minus' : 'plus'}
                    md={side === 'staged' ? 'remove' : 'add'}
                    size={16}
                    onPress={() => onToggle(row)}
                  />
                </View>
              )}
              <Text style={[styles.letter, { color: c[style.color] }]}>{style.label}</Text>
            </View>
          )
        })}
      {open && rows.length > shown && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShown((count) => count + PAGE * 3)}
          style={({ pressed }) => [styles.file, styles.more, pressed && { backgroundColor: c.wash }]}
        >
          <Text style={[styles.folder, { color: c.fgMuted }]}>Show {Math.min(rows.length - shown, PAGE * 3)} more</Text>
        </Pressable>
      )}
    </View>
  )
}

/** Everything else git does, as web's "…" menu: a sheet with a page per subject. */
function useGitMenu({
  repo,
  locked,
  view,
  setView,
  addCoAuthor,
  discardAll,
  busy,
  staged,
  unstaged,
  exec,
  commit,
}: {
  repo: GitRepoState
  /** Only how it's shown and what git said: nothing can be changed. */
  locked: boolean
  view: ChangesView
  setView: (view: ChangesView) => void
  addCoAuthor: () => Promise<void>
  discardAll: () => Promise<void>
  busy: boolean
  staged: number
  unstaged: number
  exec: (operation: GitOperation, name: string, quiet?: boolean) => Promise<string | null>
  commit: (then?: 'none' | 'push' | 'sync', amend?: boolean) => Promise<void>
}) {
  const c = useColors()
  const refs = (skipCurrent: boolean, tags: boolean): Choice[] => [
    ...repo.branches
      .filter((name) => !skipCurrent || name !== repo.branch)
      .map((name) => ({ id: name, label: name, hint: name === repo.branch ? 'current' : undefined })),
    ...repo.remoteBranches.map((name) => ({ id: name, label: name, hint: 'remote' })),
    ...(tags ? repo.tags.map((name) => ({ id: name, label: name, hint: 'tag' })) : []),
  ]
  /** A page that's a list to pick from, reached from another: chosen, it runs. */
  const [asking, setAsking] = useState<{ label: string; choices: Choice[]; mono?: boolean; run: (id: string) => void } | null>(null)
  const pick = usePicker({
    title: asking?.label ?? '',
    pages: [
      {
        key: 'pick',
        label: asking?.label ?? '',
        mono: asking?.mono,
        choices: asking?.choices ?? [],
        onPick: (id) => () => asking?.run(id),
      },
    ],
  })
  const ask = (label: string, choices: Choice[], run: (id: string) => void, mono = true) => {
    setAsking({ label, choices, run, mono })
    // Its menu is made with the next render.
    setTimeout(pick, 0)
  }
  const name = async (title: string, value = '', action = 'Create') => (await promptText(title, value, action))?.trim() || null

  const branchFrom = async (from?: string) => {
    const made = await name(from ? `New branch, from ${from}` : `New branch, from ${repo.branch}`)
    if (made) await exec({ op: 'createBranch', name: made, from }, 'Create branch')
  }
  const deleteBranch = async (branch: string) => {
    const error = await exec({ op: 'deleteBranch', name: branch }, 'Delete branch', true)
    if (error === null) return
    if (!/not fully merged/i.test(error)) return notify("Couldn't delete the branch", error)
    if (await confirmDestructive(`“${branch}” isn't fully merged`, 'Its commits that aren’t on another branch are lost.', 'Delete anyway'))
      await exec({ op: 'deleteBranch', name: branch, force: true }, 'Delete branch')
  }
  const stash = async (mode: 'tracked' | 'untracked' | 'staged') => {
    const message = await promptText('Stash message (optional)', '', 'Stash')
    if (message !== null) await exec({ op: 'stash', message, untracked: mode === 'untracked', staged: mode === 'staged' }, 'Stash')
  }
  const stashes = repo.stashes.map((text, i) => ({ id: String(i), label: text, hint: `stash@{${i}}` }))
  const confirmThen = async (title: string, line: string, action: string, run: () => Promise<unknown>) => {
    if (await confirmDestructive(title, line, action)) await run()
  }

  type Item = Omit<Choice, 'id'> & { run: () => unknown }
  const page = (key: string, label: string, items: Item[]): PickerPage => ({
    key,
    label,
    disabled: busy,
    choices: items.map(({ run: _run, ...choice }, i) => ({ id: String(i), ...choice })),
    onPick: (id) => () => void items[Number(id)]?.run(),
  })
  const output = useGitOutput()
  const none = !stashes.length
  const shown: PickerPage[] = [
    {
      key: 'view',
      label: 'View as',
      value: view.tree ? 'Tree' : 'List',
      selected: view.tree ? 'tree' : 'list',
      choices: [
        { id: 'list', label: 'List' },
        { id: 'tree', label: 'Tree' },
      ],
      onPick: (id) => setView({ ...view, tree: id === 'tree' }),
    },
    {
      key: 'sort',
      label: 'Sort by',
      value: { name: 'Name', path: 'Path', status: 'Status' }[view.sort],
      selected: view.sort,
      choices: [
        { id: 'name', label: 'Name' },
        { id: 'path', label: 'Path' },
        { id: 'status', label: 'Status' },
      ],
      onPick: (id) => setView({ ...view, sort: id as ChangesView['sort'] }),
    },
  ]
  const said: PickerPage = {
    key: 'output',
    label: 'Git Output',
    choices: output.toReversed().map((entry, i) => ({
      id: String(output.length - 1 - i),
      label: entry.command,
      detail: entry.output.trim().split('\n').at(-1) || undefined,
      hint: entry.ok ? new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'failed',
      hintColor: entry.ok ? undefined : c.danger,
    })),
    onPick: (id) => () => {
      const entry = output[Number(id)]
      if (entry) notify(entry.command, entry.output.trim() || 'It said nothing.')
    },
    note: output.length ? undefined : 'What git says shows here as you pull, push and commit.',
  }
  return usePicker({
    title: repo.fullName,
    pages: locked
      ? [...shown, said]
      : [
          page('commit', 'Commit', [
            { label: 'Commit', run: () => commit() },
            { label: 'Commit (Amend)', disabled: !repo.commits.length, run: () => commit('none', true) },
            { label: 'Commit & Push', disabled: !repo.remotes.length, run: () => commit('push') },
            { label: 'Commit & Sync', disabled: !repo.upstream, run: () => commit('sync') },
            {
              label: 'Undo Last Commit',
              disabled: !repo.commits.length,
              detail: 'Its changes stay',
              run: () => exec({ op: 'undoCommit' }, 'Undo Last Commit'),
            },
            { label: 'Add Co-author…', run: addCoAuthor },
          ]),
          page('changes', 'Changes', [
            { label: 'Stage All Changes', disabled: !unstaged, run: () => exec({ op: 'stageAll' }, 'Stage All Changes') },
            { label: 'Unstage All Changes', disabled: !staged, run: () => exec({ op: 'unstageAll' }, 'Unstage All Changes') },
            { label: 'Discard All Changes', disabled: !unstaged, run: discardAll },
          ]),
          page('sync', 'Pull, Push', [
            {
              label: repo.upstream ? 'Sync' : 'Publish Branch',
              disabled: !repo.remotes.length,
              run: () => (repo.upstream ? exec({ op: 'sync' }, 'Sync') : exec({ op: 'push' }, 'Publish Branch')),
            },
            { label: 'Pull', disabled: !repo.upstream, run: () => exec({ op: 'pull' }, 'Pull') },
            { label: 'Pull (Rebase)', disabled: !repo.upstream, run: () => exec({ op: 'pull', rebase: true }, 'Pull (Rebase)') },
            { label: 'Push', disabled: !repo.remotes.length, run: () => exec({ op: 'push' }, 'Push') },
            {
              label: 'Push (Force)',
              disabled: !repo.remotes.length,
              run: () =>
                confirmThen(`Force push “${repo.branch}”?`, "Commits on GitHub that aren't here will be lost.", 'Force push', () =>
                  exec({ op: 'push', force: true }, 'Force Push'),
                ),
            },
            { label: 'Fetch', disabled: !repo.remotes.length, run: () => exec({ op: 'fetch' }, 'Fetch') },
          ]),
          page('branch', 'Branch', [
            {
              label: 'Checkout to…',
              run: () => ask('Checkout to', refs(true, true), (ref) => void exec({ op: 'checkout', ref }, `Checkout ${ref}`)),
            },
            { label: 'Create Branch…', run: () => branchFrom() },
            { label: 'Create Branch From…', run: () => ask('Create from', refs(false, true), (ref) => void branchFrom(ref)) },
            { label: 'Merge…', run: () => ask('Merge from', refs(true, false), (ref) => void exec({ op: 'merge', ref }, `Merge ${ref}`)) },
            {
              label: 'Rebase Branch…',
              run: () =>
                ask(`Rebase “${repo.branch}” onto`, refs(true, false), (ref) => void exec({ op: 'rebase', ref }, `Rebase onto ${ref}`)),
            },
            {
              label: 'Rename Branch…',
              run: async () => {
                const next = await name('Rename branch', repo.branch, 'Rename')
                if (next && next !== repo.branch) await exec({ op: 'renameBranch', name: next }, `Rename Branch to ${next}`)
              },
            },
            {
              label: 'Delete Branch…',
              disabled: repo.branches.length < 2,
              run: () =>
                ask(
                  'Delete branch',
                  repo.branches.filter((branch) => branch !== repo.branch).map((branch) => ({ id: branch, label: branch })),
                  (branch) =>
                    void confirmThen(`Delete “${branch}”?`, 'Only here: the branch on GitHub stays.', 'Delete', () => deleteBranch(branch)),
                ),
            },
          ]),
          page('remote', 'Remote', [
            {
              label: 'Add Remote…',
              run: async () => {
                const remote = await name('Remote name', '', 'Next')
                const url = remote && (await name(`URL for “${remote}”`, '', 'Add'))
                if (remote && url) await exec({ op: 'addRemote', name: remote, url }, `Add Remote ${remote}`)
              },
            },
            {
              label: 'Remove Remote…',
              disabled: !repo.remotes.length,
              run: () =>
                ask(
                  'Remove remote',
                  repo.remotes.map((remote) => ({ id: remote, label: remote })),
                  (remote) =>
                    void confirmThen(`Remove the remote “${remote}”?`, 'The repository there stays.', 'Remove', () =>
                      exec({ op: 'removeRemote', name: remote }, `Remove Remote ${remote}`),
                    ),
                ),
            },
          ]),
          page('stash', 'Stash', [
            { label: 'Stash', disabled: !(staged + unstaged), run: () => stash('tracked') },
            { label: 'Stash (Include Untracked)', disabled: !(staged + unstaged), run: () => stash('untracked') },
            { label: 'Stash Staged', disabled: !staged, run: () => stash('staged') },
            { label: 'Apply Latest Stash', disabled: none, run: () => exec({ op: 'stashApply', index: 0 }, 'Apply Stash') },
            {
              label: 'Apply Stash…',
              disabled: none,
              run: () => ask('Apply a stash', stashes, (id) => void exec({ op: 'stashApply', index: Number(id) }, 'Apply Stash'), false),
            },
            { label: 'Pop Latest Stash', disabled: none, run: () => exec({ op: 'stashApply', index: 0, pop: true }, 'Pop Stash') },
            {
              label: 'Pop Stash…',
              disabled: none,
              run: () =>
                ask('Pop a stash', stashes, (id) => void exec({ op: 'stashApply', index: Number(id), pop: true }, 'Pop Stash'), false),
            },
            {
              label: 'Drop Stash…',
              disabled: none,
              run: () =>
                ask(
                  'Drop a stash',
                  stashes,
                  (id) =>
                    void confirmThen('Drop this stash?', "It can't be recovered.", 'Drop', () =>
                      exec({ op: 'stashDrop', index: Number(id) }, 'Drop Stash'),
                    ),
                  false,
                ),
            },
            {
              label: 'Drop All Stashes…',
              disabled: none,
              run: () =>
                confirmThen(
                  `Drop all ${stashes.length} stash${stashes.length === 1 ? '' : 'es'}?`,
                  "They can't be recovered.",
                  'Drop all',
                  () => exec({ op: 'stashClear' }, 'Drop All Stashes'),
                ),
            },
          ]),
          page('tags', 'Tags', [
            {
              label: 'Create Tag…',
              run: async () => {
                const tag = await name('Tag name')
                if (tag) await exec({ op: 'createTag', name: tag }, `Create Tag ${tag}`)
              },
            },
            {
              label: 'Delete Tag…',
              disabled: !repo.tags.length,
              run: () =>
                ask(
                  'Delete tag',
                  repo.tags.map((tag) => ({ id: tag, label: tag })),
                  (tag) => void exec({ op: 'deleteTag', name: tag }, `Delete Tag ${tag}`),
                ),
            },
            { label: 'Push Tags', disabled: !repo.tags.length || !repo.remotes.length, run: () => exec({ op: 'pushTags' }, 'Push Tags') },
          ]),
          ...shown,
          said,
        ],
  })
}

/** In the bar: the pull request there is, or a new one with the work so far. */
function PullRequestButton({ task, repos, changed }: { task: Task; repos: GitRepoState[]; changed: boolean }) {
  const c = useColors()
  const open = useOpenTaskPullRequest(task.id)
  const links = (task.sandbox?.repos ?? []).filter((repo) => repo.pullRequestUrl)
  const ahead = repos.some((repo) => repo.ahead > 0 || !repo.upstream)
  const ownBranch = task.sandbox?.repos.some((repo) => repo.branch !== repo.baseBranch)
  const canOpen = !isLocked(task) && ownBranch && (changed || ahead || !links.length)
  const start = () =>
    open.mutate(undefined, {
      onSuccess: (pull) => {
        haptics.success()
        if (pull.created) void WebBrowser.openBrowserAsync(pull.url)
      },
      onError: (error) => {
        haptics.error()
        notify("Couldn't open a pull request", apiErrorMessage(error))
      },
    })
  const icon = <Icon ios="arrow.triangle.pull" md="merge" color={c.fgMuted} />
  const choose = () =>
    showActions(
      'Pull request',
      [
        ...links.map((repo) => ({
          label: links.length > 1 ? `View in ${repo.fullName.split('/')[1]}` : 'View pull request',
          icon,
          onPress: () => void WebBrowser.openBrowserAsync(repo.pullRequestUrl!),
        })),
        ...(canOpen
          ? [
              {
                label: links.length ? 'Update pull request' : 'Open pull request',
                icon: <Icon ios="arrow.up" md="arrow_upward" color={c.fgMuted} />,
                onPress: start,
              },
            ]
          : []),
      ],
      canOpen && changed ? { note: `${links.length ? 'Updating' : 'Opening'} it commits and pushes everything first.` } : undefined,
    )
  return (
    <Stack.Screen
      options={{
        headerRight:
          links.length || canOpen
            ? () => (
                <IconButton
                  label="Pull request"
                  ios="arrow.triangle.pull"
                  md="merge"
                  size={19}
                  color={links.length ? c.success : c.foreground}
                  loading={open.isPending}
                  onPress={choose}
                />
              )
            : undefined,
      }}
    />
  )
}

/** Recent commits, newest first, on a line: blue until pushed, then purple. */
function Graph({ repos, open, onToggle }: { repos: GitRepoState[]; open: boolean; onToggle: () => void }) {
  const c = useColors()
  // With several repos, each one's commits fold away under its name.
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set())
  const toggle = (name: string) =>
    setShut((set) => {
      const next = new Set(set)
      if (!next.delete(name)) next.add(name)
      return next
    })
  return (
    <View style={[styles.graph, { borderTopColor: c.border }]}>
      <View style={styles.head}>
        <Fold open={open} onPress={onToggle} label="Graph">
          <Text style={[styles.title, { color: c.foreground }]}>Graph</Text>
        </Fold>
      </View>
      {open &&
        repos.map((repo) => (
          <View key={repo.fullName}>
            {repos.length > 1 && (
              <View style={styles.groupHead}>
                <Fold open={!shut.has(repo.fullName)} onPress={() => toggle(repo.fullName)} label={repo.fullName}>
                  <Text numberOfLines={1} style={[styles.groupTitle, { color: c.fgMuted }]}>
                    {repo.fullName}
                  </Text>
                </Fold>
              </View>
            )}
            {!shut.has(repo.fullName) && (
              <>
                {repo.ahead > 0 && (
                  <GraphRow dot="outgoing" first>
                    <Text style={[styles.subject, { color: c.foreground }]}>Outgoing Changes</Text>
                    <Text numberOfLines={1} style={[styles.author, { color: c.fgSubtle }]}>
                      {repo.branch}
                    </Text>
                  </GraphRow>
                )}
                {repo.commits.map((commit, i) => (
                  <CommitRow
                    key={commit.hash}
                    commit={commit}
                    head={i === 0}
                    pushed={i >= repo.ahead}
                    first={i === 0 && repo.ahead === 0}
                    last={i === repo.commits.length - 1}
                  />
                ))}
              </>
            )}
          </View>
        ))}
    </View>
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
  const c = useColors()
  const refs = commit.refs
    .map((ref) => ref.replace(/^HEAD -> /, '').replace(/^tag: /, ''))
    .filter((ref) => ref !== 'HEAD' && !ref.endsWith('/HEAD'))
  return (
    <GraphRow
      dot={head ? 'head' : pushed ? 'pushed' : 'local'}
      first={first}
      last={last}
      label={`${commit.subject}, by ${commit.author}`}
      onPress={() =>
        showActions(
          commit.subject,
          [
            {
              label: 'Copy commit hash',
              icon: <Icon ios="doc.on.doc" md="content_copy" color={c.fgMuted} />,
              onPress: () => void Clipboard.setStringAsync(commit.hash).then(haptics.success),
            },
          ],
          {
            note: `${commit.short} · ${commit.author} · ${new Date(commit.time * 1000).toLocaleString()}`,
          },
        )
      }
    >
      <Text numberOfLines={1} style={[styles.subject, { color: c.foreground }, head && styles.headSubject]}>
        {commit.subject}
      </Text>
      {refs.slice(0, 2).map((ref) => (
        <Text key={ref} numberOfLines={1} style={[styles.ref, { backgroundColor: ref.startsWith('origin/') ? PUSHED : BLUE }]}>
          {ref}
        </Text>
      ))}
      {!refs.length && (
        <Text numberOfLines={1} style={[styles.author, { color: c.fgSubtle }]}>
          {commit.author}
        </Text>
      )}
    </GraphRow>
  )
}

function GraphRow({
  dot,
  first,
  last,
  label,
  onPress,
  children,
}: {
  dot: 'local' | 'pushed' | 'head' | 'outgoing'
  first?: boolean
  last?: boolean
  label?: string
  onPress?: () => void
  children: ReactNode
}) {
  const c = useColors()
  const color = dot === 'pushed' ? PUSHED : c.info
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.graphRow, pressed && { backgroundColor: c.wash }]}
    >
      <View style={styles.rail}>
        {/* The line through the dots: from the row above, down to the next. */}
        <View style={[styles.railLine, { backgroundColor: color, top: first ? '50%' : 0, bottom: last ? '50%' : 0 }]} />
        <View
          style={[
            styles.dot,
            dot === 'head' || dot === 'outgoing'
              ? {
                  width: 11,
                  height: 11,
                  backgroundColor: c.background,
                  borderColor: c.info,
                  borderWidth: dot === 'head' ? 2 : 1,
                  borderStyle: dot === 'head' ? 'solid' : 'dashed',
                }
              : { backgroundColor: color },
          ]}
        />
      </View>
      {children}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 0, paddingTop: 4, gap: 0 },
  head: { height: 40, flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  fold: { flex: 1, height: '100%', flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 10 },
  chevron: { width: 16, alignItems: 'center' },
  title: { flexShrink: 1, fontSize: 15, fontWeight: '600' },
  commit: { gap: 8, paddingHorizontal: 14, paddingTop: 2, paddingBottom: 12 },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9 },
  progressText: { flex: 1, fontSize: 13, lineHeight: 18 },
  abort: { fontSize: 13, fontWeight: '500', color: LINK },
  field: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, paddingRight: 4 },
  message: {
    flex: 1,
    minHeight: 40,
    maxHeight: 160,
    paddingHorizontal: 11,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
    ...noFocusRing,
  },
  blue: { height: 40, flexDirection: 'row', alignItems: 'center', borderRadius: 8, overflow: 'hidden', backgroundColor: BLUE },
  blueMain: { flex: 1, height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  blueAlone: { justifyContent: 'center', gap: 7 },
  blueMore: { width: 44, height: '100%', alignItems: 'center', justifyContent: 'center' },
  blueText: { fontSize: 14.5, fontWeight: '500', color: '#fff' },
  split: { width: StyleSheet.hairlineWidth, height: 20, backgroundColor: 'rgba(255, 255, 255, 0.4)' },
  off: { opacity: 0.5 },
  pressed: { backgroundColor: '#026ec1' },
  nothing: { fontSize: 13, textAlign: 'center', paddingVertical: 6 },
  groupHead: { height: 38, flexDirection: 'row', alignItems: 'center', paddingRight: 14 },
  groupTitle: { flexShrink: 1, fontSize: 14 },
  count: {
    minWidth: 22,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 7,
    marginLeft: 6,
  },
  countText: { fontSize: 11.5, fontVariant: ['tabular-nums'] },
  file: { height: 38, flexDirection: 'row', alignItems: 'center', paddingRight: 14 },
  fileOpen: { flex: 1, height: '100%', flexDirection: 'row', alignItems: 'center', gap: 8 },
  folderRow: { gap: 6 },
  more: { justifyContent: 'center' },
  name: { flexShrink: 1, fontSize: 14 },
  gone: { textDecorationLine: 'line-through' },
  folder: { flex: 1, fontSize: 12.5 },
  fileActions: { flexDirection: 'row', marginRight: 6 },
  letter: { width: 22, textAlign: 'center', fontSize: 12.5, fontWeight: '600' },
  graph: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 10, paddingTop: 2 },
  graphRow: { height: 34, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 13, paddingRight: 14 },
  rail: { width: 12, height: '100%', alignItems: 'center', justifyContent: 'center' },
  railLine: { position: 'absolute', width: 1 },
  dot: { width: 8, height: 8, borderRadius: 6 },
  subject: { flexShrink: 1, fontSize: 13.5 },
  headSubject: { fontWeight: '600' },
  author: { flexShrink: 1, minWidth: 40, fontSize: 13 },
  ref: {
    maxWidth: 110,
    fontSize: 11,
    lineHeight: 17,
    fontWeight: '500',
    color: '#fff',
    borderRadius: 9,
    overflow: 'hidden',
    paddingHorizontal: 7,
  },
})
