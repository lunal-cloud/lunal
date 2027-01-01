import { randomUUID } from 'expo-crypto'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { GitHubIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import { Row, Section } from '@/components/Card'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import LoadFailed from '@/components/LoadFailed'
import Loader from '@/components/Loader'
import Page from '@/components/Page'
import PickField from '@/components/PickField'
import SaveBar, { SAVE_BAR } from '@/components/SaveBar'
import Segmented from '@/components/Segmented'
import { promptText } from '@/components/Sheet'
import { Text, TextInput } from '@/components/Text'
import TextField from '@/components/TextField'
import {
  EMPTY_PROJECT,
  type Environment,
  type EnvironmentVars,
  type RepoScripts,
  useCreateEnvironment,
  useDeleteEnvironment,
  useEnvironment,
  useUpdateEnvironment,
} from '@/hooks/useEnvironments'
import { repoOwners, useGithubRepos, useGithubStatus, useRepoBranches } from '@/hooks/useGithub'
import { useLeaveGuard } from '@/hooks/useLeaveGuard'
import { api, apiErrorMessage } from '@/lib/api'
import { environmentKey, savedVarKey, type SavedVars } from '@/lib/environmentChanges'
import { fromText, placeLabel, repoPath, toText } from '@/lib/envText'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { openNewRepo } from '@/lib/newRepo'
import { setPref } from '@/lib/prefs'
import { openText } from '@/lib/textScreen'
import { monoFont, noFocusRing, useColors } from '@/lib/theme'

/** An environment: the repos tasks clone (or none, for an empty project), their scripts and their variables. `new` makes one. */
export default function EnvironmentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const isNew = id === 'new'
  const environment = useEnvironment(isNew ? undefined : id)
  /** Bumped to drop the form's changes. */
  const [discards, setDiscards] = useState(0)

  if (isNew) {
    return (
      <>
        <Stack.Screen options={{ title: 'New environment' }} />
        <Form />
      </>
    )
  }
  if (!environment.data) {
    if (environment.isError)
      return (
        <LoadFailed
          title="Couldn't load this environment"
          error={environment.error}
          retrying={environment.isFetching}
          onRetry={() => void environment.refetch()}
        />
      )
    return <Loader />
  }
  return (
    <>
      <Stack.Screen options={{ title: environment.data.name }} />
      {/* Keyed: it starts from what's saved, again after a save or a discard. */}
      <Form
        key={`${environment.data.updatedAt}:${discards}`}
        environment={environment.data}
        onDiscard={() => setDiscards((count) => count + 1)}
      />
    </>
  )
}

/** A variable: shared by every repo (repo ''), or for one place in a repo (see lib/envText). */
type VarRow = { id: string; key: string; value: string; saved: boolean; repo: string }
type RepoRow = { fullName: string; branch: string }

const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
/** Repos one environment can hold (the server's limit). */
const MAX_REPOS = 10
const NO_SCRIPTS: RepoScripts = { setup: '', update: '', start: '' }

const SCRIPTS = [
  {
    which: 'setup',
    title: 'Setup script',
    line: 'Installs dependencies and tools. It must finish: no servers here.',
    example: 'pnpm install\npnpm build',
  },
  { which: 'update', title: 'Update script', line: 'Runs after setup. Keep it quick.', example: 'pnpm install' },
  {
    which: 'start',
    title: 'Start script',
    line: 'Runs in a terminal each time the sandbox starts, after the others. For dev servers: it can keep running.',
    example: 'pnpm dev',
  },
] as const

function Form({ environment, onDiscard }: { environment?: Environment; onDiscard?: () => void }) {
  const c = useColors()
  const github = useGithubStatus().data
  const githubReady = !!github?.configured && github.connected && !github.needsReconnect
  const repos = useGithubRepos(githubReady)
  const canCreateRepo = repoOwners(github).length > 0
  const create = useCreateEnvironment()
  const update = useUpdateEnvironment(environment?.id ?? '')
  const remove = useDeleteEnvironment()

  const [name, setName] = useState(environment?.name ?? '')
  const [repoRows, setRepoRows] = useState<RepoRow[]>(
    environment?.repos.map((repo) => ({ fullName: repo.fullName, branch: repo.baseBranch ?? '' })) ?? [{ fullName: '', branch: '' }],
  )
  const [own, setOwn] = useState<RepoScripts>({
    setup: environment?.setupScript ?? '',
    update: environment?.updateScript ?? '',
    start: environment?.startScript ?? '',
  })
  const [repoScripts, setRepoScripts] = useState<Record<string, RepoScripts>>(environment?.repoScripts ?? {})
  const [newBranchPerTask, setNewBranchPerTask] = useState(environment?.newBranchPerTask ?? false)
  const [startDuringSetup, setStartDuringSetup] = useState(environment?.startDuringSetup ?? false)
  const [vars, setVars] = useState<VarRow[]>(() => [
    ...(environment?.envVarNames ?? []).map((key) => ({ id: randomUUID(), key, value: '', saved: true, repo: '' })),
    ...Object.entries(environment?.repoEnvVarNames ?? {}).flatMap(([repo, keys]) =>
      keys.map((key) => ({ id: randomUUID(), key, value: '', saved: true, repo })),
    ),
  ])
  /** What the variables are saved as, to tell what changed. A value is undefined until it's here. */
  const [savedVars, setSavedVars] = useState<SavedVars>(() => new Map(vars.map((row) => [savedVarKey(row.repo, row.key), undefined])))
  const [valuesFailed, setValuesFailed] = useState(false)

  // The saved values, fetched on their own (never kept in the cache), filled into the rows not touched yet.
  const id = environment?.id
  const hasSaved = savedVars.size > 0
  useEffect(() => {
    if (!id || !hasSaved) return
    let live = true
    api
      .get<EnvironmentVars>(`/environments/${id}/env-vars`)
      .then(({ shared, repos: byRepo }) => {
        if (!live) return
        const all = [['', shared] as const, ...Object.entries(byRepo)]
        setSavedVars(
          new Map(all.flatMap(([repo, values]) => Object.entries(values).map(([key, value]) => [savedVarKey(repo, key), value] as const))),
        )
        setVars((rows) =>
          rows.map((row) => {
            const value = row.repo ? byRepo[row.repo]?.[row.key] : shared[row.key]
            return row.saved && !row.value && value !== undefined ? { ...row, value } : row
          }),
        )
      })
      .catch(() => live && setValuesFailed(true))
    return () => {
      live = false
    }
  }, [id, hasSaved])

  const picked = repoRows.filter((row) => row.fullName)
  const repoNames = picked.map((row) => row.fullName)
  /** A repo is optional: without one it's an empty project. A row left blank counts as none. */
  const empty = !picked.length
  const hasSetup = [
    own,
    ...Object.entries(repoScripts).flatMap(([place, s]) => (repoNames.includes(place.split('#')[0]!) ? [s] : [])),
  ].some((s) => s.setup.trim() || s.update.trim())
  const formKey = environmentKey(
    {
      name,
      repoRows,
      setupScript: own.setup,
      updateScript: own.update,
      startScript: own.start ?? '',
      newBranchPerTask,
      startDuringSetup,
      repoScripts,
      vars,
    },
    savedVars,
  )
  const [startKey] = useState(formKey)
  const changed = formKey !== startKey
  const saving = create.isPending || update.isPending
  const leave = useLeaveGuard(changed && !saving)

  const save = async () => {
    const named = vars.filter((row) => row.key.trim())
    const bad = named.find((row) => !VAR_NAME.test(row.key.trim()))
    const twice = named.find((row, i) => named.findIndex((other) => other.key.trim() === row.key.trim() && other.repo === row.repo) !== i)
    if (bad) return notify(`${bad.key} isn't a valid variable name`, 'Letters, numbers and _, not starting with a number.')
    if (twice) return notify(`${twice.key} is there twice`, `Both in ${placeLabel(twice.repo)}.`)
    // A saved variable whose value isn't here keeps it.
    const entries = (place: string) =>
      Object.fromEntries(
        named.filter((row) => row.repo === place).map((row) => [row.key.trim(), row.saved && !row.value ? null : row.value] as const),
      )
    // Every file of every repo still in it (its root .env too, so emptying that clears it).
    const files = [
      ...new Set([...repoNames, ...named.map((row) => row.repo).filter((place) => place && repoNames.includes(place.split('#')[0]!))]),
    ]
    const input = {
      name: name.trim(),
      repos: picked.map((row) => ({ fullName: row.fullName, baseBranch: row.branch.trim() || null })),
      setupScript: own.setup,
      updateScript: own.update,
      startScript: own.start ?? '',
      newBranchPerTask,
      startDuringSetup,
      repoScripts: Object.fromEntries(Object.entries(repoScripts).filter(([place]) => repoNames.includes(place.split('#')[0]!))),
      envVars: entries(''),
      repoEnvVars: Object.fromEntries(files.map((place) => [place, entries(place)])),
    }
    try {
      if (environment) await update.mutateAsync(input)
      else {
        const made = await create.mutateAsync(input)
        // The next task starts in it.
        setPref('lunal.new-task.environment', made.id)
        leave()
        router.back()
      }
      haptics.success()
    } catch (error) {
      haptics.error()
      notify("Couldn't save", apiErrorMessage(error))
    }
  }

  const destroy = async () => {
    if (
      !environment ||
      !(await confirmDestructive(`Delete ${environment.name}?`, 'Tasks already in it keep working from their repos.', 'Delete'))
    )
      return
    leave()
    router.back()
    remove.mutate(environment.id, {
      onError: (error) => {
        haptics.error()
        notify("Couldn't delete it", apiErrorMessage(error))
      },
    })
  }

  const setRow = (index: number, next: Partial<RepoRow>) =>
    setRepoRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...next } : row)))
  return (
    <View style={{ flex: 1 }}>
      <Page bottom={environment && changed ? SAVE_BAR : 0}>
        <TextField
          label="Name"
          optional
          value={name}
          onChangeText={setName}
          maxLength={80}
          placeholder={repoNames.join(', ') || EMPTY_PROJECT}
          hint="Shown in the task box."
        />

        <Section
          title="Repositories"
          note={
            empty
              ? 'No repo: each task starts in its own empty project. No GitHub needed.'
              : 'Cloned into their own folders. One pull request each.'
          }
        >
          {repoRows.map((row, i) => (
            <View key={i} style={[styles.repo, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }]}>
              <View style={styles.repoTop}>
                <View style={styles.fill}>
                  <PickField
                    hideLabel
                    label="Repository"
                    icon={<GitHubIcon size={16} color={c.fgMuted} />}
                    value={row.fullName}
                    placeholder={repos.isLoading ? 'Loading repositories…' : githubReady ? 'Pick a repository' : 'Connect GitHub first'}
                    // Each repo is in it once.
                    options={(repos.data ?? [])
                      .filter((repo) => repo.fullName === row.fullName || !repoNames.includes(repo.fullName))
                      .map((repo) => ({ id: repo.fullName, label: repo.fullName, hint: repo.canPush ? undefined : 'read-only' }))}
                    onChange={(fullName) => setRow(i, { fullName, branch: '' })}
                    actions={[
                      ...(canCreateRepo
                        ? [
                            {
                              label: 'New repository…',
                              icon: <Icon ios="plus" md="add" size={17} color={c.fgMuted} />,
                              onPress: () => openNewRepo((repo) => setRow(i, { fullName: repo.fullName, branch: '' })),
                            },
                          ]
                        : []),
                      {
                        label: githubReady ? 'Repositories on GitHub' : 'Connect GitHub',
                        icon: <GitHubIcon size={17} color={c.fgMuted} />,
                        onPress: () => router.push('/github'),
                      },
                    ]}
                  />
                </View>
                {/* The last one too: without repos, tasks start in an empty project. */}
                <IconButton
                  label={`Remove ${row.fullName || 'repository'}`}
                  ios="xmark"
                  md="close"
                  size={15}
                  onPress={() => setRepoRows((rows) => rows.filter((_, j) => j !== i))}
                />
              </View>
              {row.fullName ? <Branch repo={row.fullName} value={row.branch} onChange={(branch) => setRow(i, { branch })} /> : null}
            </View>
          ))}
          {repoRows.length < MAX_REPOS && (
            <Row
              first={!repoRows.length}
              title="Add repository"
              chevron={false}
              right={<Icon ios="plus" md="add" size={16} color={c.fgMuted} />}
              onPress={() => setRepoRows((rows) => [...rows, { fullName: '', branch: '' }])}
            />
          )}
        </Section>

        {/* An empty project has one branch, and nowhere to push. */}
        <View style={[styles.block, empty && { display: 'none' }]}>
          <Text style={[styles.heading, { color: c.fgMuted }]}>Tasks work on</Text>
          <Segmented
            label="Tasks work on"
            value={newBranchPerTask ? 'own' : 'base'}
            options={[
              { value: 'base', label: 'Base branch' },
              { value: 'own', label: 'Own branch' },
            ]}
            onChange={(value) => setNewBranchPerTask(value === 'own')}
          />
          <Text style={[styles.note, { color: c.fgSubtle }]}>
            {newBranchPerTask
              ? 'Each task gets its own branch; you merge it with a pull request.'
              : 'The base branch itself: the agent commits there and pushes straight to it.'}
          </Text>
        </View>

        <Scripts repos={repoNames} own={own} setOwn={setOwn} byPlace={repoScripts} setByPlace={setRepoScripts} />

        {/* Only with something to wait for. */}
        <View style={[styles.block, !hasSetup && { display: 'none' }]}>
          <Text style={[styles.heading, { color: c.fgMuted }]}>Agent starts</Text>
          <Segmented
            label="When the agent starts"
            value={startDuringSetup ? 'during' : 'after'}
            options={[
              { value: 'after', label: 'After setup' },
              { value: 'during', label: 'Right away' },
            ]}
            onChange={(value) => setStartDuringSetup(value === 'during')}
          />
          <Text style={[styles.note, { color: c.fgSubtle }]}>
            {startDuringSetup
              ? 'It reads the code while the scripts run, and waits for them before it builds or tests.'
              : 'Once the setup and update scripts are done.'}
          </Text>
        </View>
        <Variables repos={repoNames} rows={vars} setRows={setVars} saved={savedVars} failed={valuesFailed} />

        {environment ? (
          <Button variant="danger" label="Delete environment" onPress={() => void destroy()} />
        ) : (
          <Button label="Create environment" loading={saving} onPress={() => void save()} />
        )}
      </Page>
      {environment && <SaveBar open={changed} saving={saving} onSave={() => void save()} onDiscard={onDiscard} />}
    </View>
  )
}

/** The branch a repo's tasks start from: '' follows its default, whatever that becomes. */
function Branch({ repo, value, onChange }: { repo: string; value: string; onChange: (branch: string) => void }) {
  const c = useColors()
  const branches = useRepoBranches(repo)
  const standard = branches.data?.defaultBranch ?? ''
  return (
    <PickField
      hideLabel
      mono
      label="Branch to start from"
      icon={<Icon ios="arrow.triangle.branch" md="account_tree" size={15} color={c.fgMuted} />}
      value={value || standard}
      placeholder={branches.isLoading ? 'Loading branches…' : 'Default branch'}
      options={(branches.data?.branches ?? (value ? [value] : [])).map((name) => ({
        id: name,
        label: name,
        hint: name === standard ? 'default' : undefined,
      }))}
      onChange={(branch) => onChange(branch === standard ? '' : branch)}
    />
  )
}

/** Asks for a path in a repo, again until it is one; null when cancelled. */
const askPath = async (title: string, example: string): Promise<string | null> => {
  const typed = await promptText(title, '', 'Add')
  if (typed === null) return null
  const path = repoPath(typed)
  if (path === null) {
    notify("That isn't a path in the repo", `Try one like ${example}.`)
    return null
  }
  return path
}

/** Scripts for the whole environment (''), a repo ("owner/name") or a folder in one ("owner/name#core"). */
function Scripts({
  repos,
  own,
  setOwn,
  byPlace,
  setByPlace,
}: {
  repos: string[]
  own: RepoScripts
  setOwn: (scripts: RepoScripts) => void
  byPlace: Record<string, RepoScripts>
  setByPlace: (change: (all: Record<string, RepoScripts>) => Record<string, RepoScripts>) => void
}) {
  const c = useColors()
  const several = repos.length > 1
  const [picked, setPicked] = useState('')
  const [added, setAdded] = useState<string[]>([])
  // With one repo, its root is the environment's own place, so '' stands for it.
  const places = [
    '',
    ...repos.flatMap((repo) => [
      ...(several ? [repo] : []),
      ...[...new Set([...Object.keys(byPlace), ...added].filter((place) => place.startsWith(`${repo}#`)))].sort(),
    ]),
  ]
  const place = places.includes(picked) ? picked : ''
  const scripts = place ? (byPlace[place] ?? NO_SCRIPTS) : own
  const label = (at: string) => {
    if (!at) return several ? 'Whole environment' : (repos[0]?.split('/')[1] ?? 'Repo')
    const [repo = '', folder] = at.split('#')
    return [repo.split('/')[1] ?? repo, ...(folder?.split('/') ?? [])].join(' › ')
  }
  const has = (at: string) => Object.values(at ? (byPlace[at] ?? NO_SCRIPTS) : own).some((script) => script?.trim())
  const addFolder = async (repo: string) => {
    const path = await askPath(`Folder in ${repo.split('/')[1]}`, 'core or apps/web')
    if (path === null) return
    const at = path ? `${repo}#${path}` : several ? repo : ''
    setAdded((all) => [...all, at])
    setPicked(at)
  }

  return (
    <View style={styles.block}>
      <Section
        title="Scripts"
        note="Bash, with your variables, when a task’s sandbox starts: the environment’s first, then each repo’s in its folder."
      >
        {repos.length > 0 && (
          <View style={styles.inset}>
            <PickField
              hideLabel
              label="Scripts for"
              icon={<Icon ios="folder" md="folder" size={16} color={c.fgMuted} />}
              value={place}
              options={places.map((at) => ({ id: at, label: label(at), hint: has(at) ? 'has scripts' : undefined }))}
              onChange={setPicked}
              actions={repos.map((repo) => ({
                label: several ? `Add folder in ${repo.split('/')[1]}…` : 'Add folder…',
                icon: <Icon ios="folder.badge.plus" md="create_new_folder" size={18} color={c.fgMuted} />,
                onPress: () => void addFolder(repo),
              }))}
            />
          </View>
        )}
        {SCRIPTS.map(({ which, title, line, example }, i) => {
          const value = scripts[which] ?? ''
          return (
            <Pressable
              key={which}
              accessibilityRole="button"
              accessibilityLabel={`Edit ${title.toLowerCase()}`}
              onPress={() =>
                openText({
                  title,
                  line: place ? `${line} It runs in ${label(place)}.` : line,
                  value,
                  placeholder: example,
                  mono: true,
                  onDone: (text) => {
                    const next = { ...scripts, [which]: text }
                    if (place) setByPlace((all) => ({ ...all, [place]: next }))
                    else setOwn(next)
                  },
                })
              }
              style={({ pressed }) => [
                styles.script,
                (i > 0 || repos.length > 0) && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
                pressed && { backgroundColor: c.wash },
              ]}
            >
              <View style={styles.scriptTop}>
                <Text style={[styles.scriptTitle, { color: c.foreground }]}>{title}</Text>
                <Icon ios="chevron.right" md="chevron_right" size={14} color={c.fgFaint} />
              </View>
              {value.trim() ? (
                <Text numberOfLines={4} style={[styles.code, { color: c.fgMuted, backgroundColor: c.wash }]}>
                  {value.trim()}
                </Text>
              ) : (
                <Text style={[styles.note, { color: c.fgSubtle }]}>{line}</Text>
              )}
            </Pressable>
          )
        })}
      </Section>
    </View>
  )
}

/** Every variable, by where it goes. A row opens to change it; the raw editor takes a whole .env file. */
function Variables({
  repos,
  rows,
  setRows,
  saved,
  failed,
}: {
  repos: string[]
  rows: VarRow[]
  setRows: (change: (rows: VarRow[]) => VarRow[]) => void
  saved: SavedVars
  failed: boolean
}) {
  const c = useColors()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  /** Env files made here that have no variables yet, so they can be picked. */
  const [files, setFiles] = useState<string[]>([])
  const places = [
    '',
    ...repos.flatMap((repo) => [
      repo,
      ...[...new Set([...rows.map((row) => row.repo), ...files].filter((place) => place.startsWith(`${repo}#`)))].sort(),
    ]),
  ]
  // Its repo or file is gone: back to all.
  const at = filter === 'all' || places.includes(filter) ? filter : 'all'
  const q = query.trim().toLowerCase()
  const groups = (at === 'all' ? places : [at])
    .map((place) => ({
      place,
      rows: rows.filter((row) => row.repo === place && (row.id === open || !q || row.key.toLowerCase().includes(q))),
    }))
    .filter((group) => group.rows.length)
  const count = rows.filter((row) => row.key.trim()).length
  /** Saved, but its value isn't here (yet): moved or renamed now, it would be lost. */
  const waiting = (row: VarRow) => row.saved && !row.value && saved.get(savedVarKey(row.repo, row.key)) === undefined

  const change = (id: string, next: Partial<VarRow>) => setRows((all) => all.map((row) => (row.id === id ? { ...row, ...next } : row)))
  const add = (place: string) => {
    const id = randomUUID()
    setQuery('')
    setRows((all) => [...all, { id, key: '', value: '', saved: false, repo: place }])
    setOpen(id)
  }
  const addFile = async (repo: string) => {
    const path = await askPath(`Env file in ${repo.split('/')[1]}`, 'core/.env')
    if (!path) return
    const place = path === '.env' ? repo : `${repo}#${path}`
    setFiles((all) => [...all, place])
    setFilter(place)
  }
  const raw = () => {
    const inside = at === 'all' ? rows : rows.filter((row) => row.repo === at)
    // A value that isn't here would come back empty.
    if (inside.some(waiting))
      return failed
        ? notify("Couldn't load the values", 'Open this environment again to edit them as text.')
        : notify('Still loading the values', 'Try again in a moment.')
    openText({
      title: at === 'all' ? 'All variables' : placeLabel(at),
      line:
        at === 'all'
          ? `One NAME=value a line, shared ones first.${repos.length ? ` A file’s go under its “# ${repos[0]}/.env” line.` : ''} Remove a line to remove the variable.`
          : 'One NAME=value a line; paste the whole file. Remove a line to remove the variable.',
      value: toText(inside, at),
      placeholder: 'DATABASE_URL=postgres://…\nAPI_KEY=sk-…',
      mono: true,
      count: (text) => {
        const found = fromText(text, at, repos).length
        return `${found} variable${found === 1 ? '' : 's'}`
      },
      onDone: (text) => {
        const before = new Map(inside.map((row) => [savedVarKey(row.repo, row.key.trim()), row.id]))
        const next = fromText(text, at, repos).map((row): VarRow => ({
          ...row,
          id: before.get(savedVarKey(row.repo, row.key)) ?? randomUUID(),
          saved: false,
        }))
        setRows((all) => (at === 'all' ? next : [...all.filter((row) => row.repo !== at), ...next]))
      },
    })
  }

  return (
    <View style={styles.block}>
      <View style={styles.varsHead}>
        <View style={styles.fill}>
          <Text style={[styles.heading, { color: c.fgMuted }]}>Environment variables{count ? ` · ${count}` : ''}</Text>
          <Text style={[styles.note, { color: c.fgSubtle }]}>
            Shared ones apply everywhere; the rest go in a repo’s .env files. Encrypted.
          </Text>
        </View>
        <Button small variant="secondary" label="Edit as text" onPress={raw} />
      </View>
      {failed && (
        <Text accessibilityRole="alert" style={[styles.note, { color: c.danger }]}>
          Couldn't load the saved values. Ones you don't change stay as they are.
        </Text>
      )}
      {repos.length > 0 && (
        <PickField
          hideLabel
          label="Show"
          icon={<Icon ios="doc" md="description" size={16} color={c.fgMuted} />}
          value={at}
          options={[
            { id: 'all', label: 'All variables', hint: String(count) },
            ...places.map((place) => ({
              id: place,
              label: placeLabel(place),
              hint: String(rows.filter((row) => row.repo === place && row.key.trim()).length),
            })),
          ]}
          onChange={setFilter}
          actions={repos.map((repo) => ({
            label: repos.length > 1 ? `New env file in ${repo.split('/')[1]}…` : 'New env file…',
            icon: <Icon ios="doc.badge.plus" md="note_add" size={18} color={c.fgMuted} />,
            onPress: () => void addFile(repo),
          }))}
        />
      )}
      {(count > 0 || !!q) && (
        <View style={styles.tools}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search by name"
            placeholderTextColor={c.fgFaint}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            accessibilityLabel="Search variables"
            style={[styles.search, { color: c.foreground, backgroundColor: c.wash, borderColor: c.border }]}
          />
          <IconButton
            label={shown ? 'Hide values' : 'Show values'}
            ios={shown ? 'eye.slash' : 'eye'}
            md={shown ? 'visibility_off' : 'visibility'}
            onPress={() => setShown(!shown)}
          />
        </View>
      )}
      <Section>
        {groups.map((group, g) => (
          <View key={group.place || 'shared'}>
            {at === 'all' && places.length > 1 && (
              <Text
                numberOfLines={1}
                style={[
                  styles.place,
                  !!group.place && styles.placeFile,
                  { color: c.fgMuted, backgroundColor: c.wash },
                  g > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
                ]}
              >
                {placeLabel(group.place)}
              </Text>
            )}
            {group.rows.map((row, i) => (
              <Variable
                key={row.id}
                row={row}
                first={i === 0 && g === 0}
                shown={shown}
                waiting={waiting(row)}
                open={open === row.id}
                places={places}
                onOpen={() => setOpen(open === row.id ? null : row.id)}
                onChange={(next) => change(row.id, next)}
                onRemove={() => setRows((all) => all.filter((other) => other.id !== row.id))}
              />
            ))}
          </View>
        ))}
        <Row
          first={!groups.length}
          title={q && !groups.length ? 'No matches: add variable' : 'Add variable'}
          chevron={false}
          right={<Icon ios="plus" md="add" size={16} color={c.fgMuted} />}
          onPress={() => add(at === 'all' ? '' : at)}
        />
      </Section>
    </View>
  )
}

function Variable({
  row,
  first,
  shown,
  waiting,
  open,
  places,
  onOpen,
  onChange,
  onRemove,
}: {
  row: VarRow
  first: boolean
  shown: boolean
  waiting: boolean
  open: boolean
  places: string[]
  onOpen: () => void
  onChange: (next: Partial<VarRow>) => void
  onRemove: () => void
}) {
  const c = useColors()
  const name = row.key.trim()
  const bad = !!name && !VAR_NAME.test(name)
  const edge = !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }
  if (!open) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Edit ${name || 'variable'}`}
        onPress={onOpen}
        style={({ pressed }) => [styles.variable, edge, pressed && { backgroundColor: c.wash }]}
      >
        <Text numberOfLines={1} style={[styles.varName, { color: bad ? c.danger : name ? c.foreground : c.fgFaint }]}>
          {name || 'No name yet'}
        </Text>
        <Text numberOfLines={1} style={[styles.varValue, { color: c.fgSubtle }]}>
          {row.value ? (shown ? row.value.replace(/\n/g, ' ') : '••••••') : waiting ? 'saved' : 'empty'}
        </Text>
      </Pressable>
    )
  }
  return (
    <View style={[styles.editor, edge, { backgroundColor: c.wash }]}>
      <TextField
        label="Name"
        mono
        value={row.key}
        editable={!waiting}
        autoFocus={!row.key}
        placeholder="NAME"
        onChangeText={(key) => onChange({ key, saved: false })}
        error={bad ? 'Letters, numbers and _, not starting with a number.' : null}
      />
      <TextField
        label="Value"
        mono
        value={row.value}
        placeholder={waiting ? 'Saved' : 'value'}
        autoComplete="off"
        spellCheck={false}
        multiline
        style={styles.valueBox}
        onChangeText={(value) => onChange({ value, saved: row.saved && value === '' ? false : row.saved })}
      />
      {places.length > 1 && (
        <PickField
          label="For"
          disabled={waiting}
          value={row.repo}
          options={places.map((place) => ({ id: place, label: placeLabel(place) }))}
          onChange={(repo) => onChange({ repo, saved: false })}
        />
      )}
      <View style={styles.editorActions}>
        <Button small variant="danger" label="Remove" onPress={onRemove} />
        <View style={styles.fill} />
        <Button small variant="secondary" label="Done" onPress={onOpen} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  block: { gap: 8 },
  heading: { fontSize: 13, fontWeight: '500', paddingHorizontal: 4 },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 4 },
  repo: { gap: 8, padding: 12 },
  repoTop: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  inset: { padding: 12 },
  script: { gap: 6, paddingHorizontal: 16, paddingVertical: 13 },
  scriptTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  scriptTitle: { fontSize: 15, fontWeight: '500' },
  code: {
    fontFamily: monoFont,
    fontSize: 12.5,
    lineHeight: 18,
    borderRadius: 8,
    overflow: 'hidden',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  varsHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  search: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 15,
    ...noFocusRing,
  },
  place: { fontSize: 12.5, fontWeight: '500', paddingHorizontal: 16, paddingVertical: 7 },
  placeFile: { fontFamily: monoFont, fontSize: 12, fontWeight: '400' },
  variable: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  varName: { flexShrink: 1, fontFamily: monoFont, fontSize: 13 },
  varValue: { flex: 1, minWidth: 60, textAlign: 'right', fontFamily: monoFont, fontSize: 12.5 },
  editor: { gap: 12, padding: 14 },
  valueBox: { minHeight: 44, maxHeight: 160 },
  editorActions: { flexDirection: 'row', alignItems: 'center' },
})
