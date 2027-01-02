import { api, messageOf } from '../api/client.js'
import type { Environment, EnvVars } from '../api/types.js'
import { data, optimistic } from '../data.js'
import { fromEnvFile, toEnvFile } from '../env-file.js'
import { dim, green, pink, red, yellow } from '../tui/style.js'
import { clean, wrap } from '../tui/text.js'
import type { App } from './app.js'
import { pickBranch } from './menus.js'
import type { PickItem } from './overlays.js'
import { Page, type Row } from './page.js'
import { edit } from './system.js'

/* Where tasks run: their repos, scripts and variables. */

const pickRepo = (app: App, without: string[], onPick: (fullName: string) => void, more: PickItem[] = []) =>
  app.pick({
    title: 'Repository',
    placeholder: 'Find a repo, or type owner/name',
    empty:
      data.github.data?.configured && !data.github.data.connected
        ? 'Connect GitHub to see your repos.'
        : (data.repos.error ?? 'Loading your repos…'),
    items: () => [
      ...(data.repos.get() ?? [])
        .filter((repo) => !without.includes(repo.fullName))
        .map((repo) => ({ label: repo.fullName, hint: repo.private ? 'private' : '', run: () => onPick(repo.fullName) })),
      ...more,
    ],
    typed: (query) =>
      /^[\w.-]+\/[\w.-]+$/.test(query) && !data.repos.data?.some((repo) => repo.fullName.toLowerCase() === query.toLowerCase())
        ? { label: `Use ${query}`, run: () => onPick(query) }
        : null,
  })

/** Makes a repo on GitHub, then uses it. */
const newRepo = (app: App, onMade: (fullName: string) => void) => {
  const github = data.github.data
  const owners = github?.configured && github.connected ? github.installations.map((one) => one.account) : []
  if (!owners.length) return app.say('Connect GitHub first, in Settings.')
  app.form({
    title: 'New repository',
    action: 'Create',
    fields: [
      { key: 'owner', label: 'Owner', options: owners.map((owner) => ({ value: owner, label: owner })) },
      { key: 'name', label: 'Name', required: true, placeholder: 'my-project' },
      {
        key: 'visibility',
        label: 'Who can see it',
        options: [
          { value: 'private', label: 'Private' },
          { value: 'public', label: 'Public' },
        ],
      },
    ],
    onSubmit: async ({ owner, name, visibility }) => {
      const repo = await api.post<{ fullName: string }>('/github/repos', { owner, name, private: visibility === 'private' }, 60_000)
      void data.repos.again()
      onMade(repo.fullName)
    },
  })
}

export const newEnvironment = (app: App, then?: (made: Environment) => void) => {
  const make = (body: { repos: { fullName: string; baseBranch: null }[]; name?: string }) =>
    app.attempt(async () => {
      const made = await api.post<Environment>('/environments', body, 60_000)
      data.environments.change((list) => [...list, made])
      void data.environments.again()
      then?.(made)
    }, 'Environment made')
  pickRepo(app, [], (fullName) => void make({ repos: [{ fullName, baseBranch: null }] }), [
    {
      label: 'Create a new repository…',
      section: 'More',
      run: () => newRepo(app, (fullName) => void make({ repos: [{ fullName, baseBranch: null }] })),
    },
    { label: 'Start with an empty project', hint: 'no repo', section: 'More', run: () => void make({ repos: [], name: 'Empty project' }) },
  ])
}

const lineCount = (text: string) =>
  text.trim() ? `${text.trim().split('\n').length} ${text.trim().includes('\n') ? 'lines' : 'line'}` : 'none'

export const editEnvironment = (app: App, id: string) => {
  const current = () => data.environments.get()?.find((one) => one.id === id)
  const save = (change: Partial<Environment>) =>
    optimistic(
      data.environments,
      (list) => list.map((one) => (one.id === id ? { ...one, ...change } : one)),
      () => api.patch(`/environments/${id}`, change, 60_000),
    ).then(() => void data.environments.again())
  const script = (name: string, file: string, text: string, put: (text: string) => Partial<Environment>) => () =>
    void app.attempt(async () => {
      const after = await edit(app.terminal, file, text)
      if (after === null) return
      await save(put(after))
      app.say(`${name} saved`, 'ok')
    })

  const variables = (repo: string | null) =>
    void app.attempt(async () => {
      const saved = await api.get<EnvVars>(`/environments/${id}/env-vars`)
      const before = (repo ? saved.repos[repo] : saved.shared) ?? {}
      const place = repo ? (repo.includes('#') ? repo.slice(repo.indexOf('#') + 1) : '.env') : 'every repo'
      const intro = `# Variables for ${repo ? `${repo.split('#')[0]} (${place})` : 'every repo'}, as NAME=value. Save and close to keep them.\n`
      let text = `${intro}${toEnvFile(before)}\n`
      for (;;) {
        const after = await edit(app.terminal, 'variables.env', text)
        if (after === null) return
        text = after
        try {
          const vars = fromEnvFile(text)
          await api.patch(`/environments/${id}`, repo ? { repoEnvVars: { ...saved.repos, [repo]: vars } } : { envVars: vars }, 60_000)
          void data.environments.again()
          return app.say('Variables saved', 'ok')
        } catch (error) {
          // What they wrote isn't lost: it opens again with what's wrong at the top.
          const why = messageOf(error)
          const again = await new Promise<boolean>((resolve) => {
            const close = app.pick({
              title: why,
              items: () => [
                { label: 'Fix it', run: () => resolve(true) },
                { label: 'Leave it unsaved', run: () => resolve(false) },
              ],
            })
            void close
          })
          if (!again) return
        }
      }
    })

  app.open(
    new Page({
      title: current()?.name ?? 'Environment',
      empty: () => 'This environment is gone.',
      rows: (): Row[] => {
        const env = current()
        if (!env) return []
        const repoRows = env.repos.map((repo) => ({
          section: 'Repositories',
          label: repo.fullName,
          value: `⎇ ${repo.baseBranch ?? 'default branch'}`,
          run: () =>
            app.pick({
              title: repo.fullName,
              items: () => [
                {
                  label: 'Start from another branch…',
                  run: () =>
                    pickBranch(
                      app,
                      repo.fullName,
                      repo.baseBranch ?? '',
                      (baseBranch) =>
                        void app.attempt(() => save({ repos: env.repos.map((one) => (one === repo ? { ...one, baseBranch } : one)) })),
                    ),
                },
                ...(repo.baseBranch
                  ? [
                      {
                        label: 'Start from its default branch',
                        run: () =>
                          void app.attempt(() =>
                            save({ repos: env.repos.map((one) => (one === repo ? { ...one, baseBranch: null } : one)) }),
                          ),
                      },
                    ]
                  : []),
                { label: 'Take it out', run: () => void app.attempt(() => save({ repos: env.repos.filter((one) => one !== repo) })) },
              ],
            }),
        }))
        const repoScripts = [...new Set([...env.repos.map((repo) => repo.fullName), ...Object.keys(env.repoScripts)])].flatMap((key) =>
          (['setup', 'update', 'start'] as const).flatMap((kind) => {
            const all = env.repoScripts[key]
            const text = all?.[kind] ?? ''
            // Folders inside a repo show only what they have.
            if (key.includes('#') && !text) return []
            return [
              {
                section: `Scripts of ${key.replace('#', ' · ')}`,
                label: { setup: 'Setup', update: 'Update', start: 'Start' }[kind],
                value: lineCount(text),
                run: script('Script', `${kind}.sh`, text, (after) => ({
                  repoScripts: { ...env.repoScripts, [key]: { setup: '', update: '', ...all, [kind]: after } },
                })),
              },
            ]
          }),
        )
        const varKeys = [...new Set([...env.repos.map((repo) => repo.fullName), ...Object.keys(env.repoEnvVarNames)])]
        return [
          {
            section: 'Environment',
            label: 'Name',
            value: env.name,
            run: () => app.ask('Name', { value: env.name, onSubmit: (name) => save({ name }) }),
          },
          {
            section: 'Environment',
            label: 'A new branch for each task',
            value: env.newBranchPerTask ? 'on' : 'off',
            run: () => void app.attempt(() => save({ newBranchPerTask: !env.newBranchPerTask })),
          },
          ...repoRows,
          {
            section: 'Repositories',
            label: `${pink('+')} Add a repo`,
            run: () =>
              pickRepo(
                app,
                env.repos.map((repo) => repo.fullName),
                (fullName) => void app.attempt(() => save({ repos: [...env.repos, { fullName, baseBranch: null }] })),
                [
                  {
                    label: 'Create a new repository…',
                    section: 'More',
                    run: () =>
                      newRepo(app, (fullName) => void app.attempt(() => save({ repos: [...env.repos, { fullName, baseBranch: null }] }))),
                  },
                ],
              ),
          },
          {
            section: 'Scripts for all of it',
            label: 'Setup',
            value: lineCount(env.setupScript),
            about: 'Runs once, then it’s saved: later tasks start from there.',
            run: script('Setup script', 'setup.sh', env.setupScript, (setupScript) => ({ setupScript })),
          },
          {
            section: 'Scripts for all of it',
            label: 'Update',
            value: lineCount(env.updateScript),
            about: 'Runs at the start of each task.',
            run: script('Update script', 'update.sh', env.updateScript, (updateScript) => ({ updateScript })),
          },
          {
            section: 'Scripts for all of it',
            label: 'Start',
            value: lineCount(env.startScript),
            about: 'Keeps running: a dev server, a database.',
            run: script('Start script', 'start.sh', env.startScript, (startScript) => ({ startScript })),
          },
          {
            section: 'Scripts for all of it',
            label: 'Start before setup is done',
            value: env.startDuringSetup ? 'on' : 'off',
            run: () => void app.attempt(() => save({ startDuringSetup: !env.startDuringSetup })),
          },
          ...repoScripts,
          {
            section: 'Variables',
            label: 'For every repo',
            value: env.envVarNames.length ? env.envVarNames.join(', ') : 'none',
            run: () => variables(null),
          },
          ...varKeys.map((key) => ({
            section: 'Variables',
            label: key.replace('#', ' · '),
            value: env.repoEnvVarNames[key]?.length ? env.repoEnvVarNames[key].join(', ') : 'none',
            run: () => variables(key),
          })),
          ...env.snapshots.map((one) => ({
            section: 'Saved setups',
            label: one.provider,
            value:
              one.status === 'READY'
                ? one.upToDate
                  ? green('ready')
                  : yellow('being renewed')
                : one.status === 'BUILDING'
                  ? 'building'
                  : red('failed'),
            about: one.error ?? undefined,
            run: () =>
              app.read(`Setup on ${one.provider}`, (columns) => [
                ...(one.error ? [...wrap(red(clean(one.error)), columns), ''] : []),
                ...(one.log ? wrap(clean(one.log), columns) : [dim('Nothing was logged.')]),
              ]),
          })),
          {
            section: 'More',
            label: red('Delete this environment'),
            run: () =>
              app.confirm({
                title: `Delete ${env.name}?`,
                text: 'Threads that ran in it stay.',
                action: 'Delete',
                danger: true,
                onConfirm: async () => {
                  await optimistic(
                    data.environments,
                    (list) => list.filter((one) => one.id !== id),
                    () => api.delete(`/environments/${id}`, undefined, 60_000),
                  )
                  app.back()
                },
              }),
          },
        ]
      },
    }),
  )
}

export const environmentsPage = (app: App) =>
  new Page({
    title: 'Environments',
    empty: () => 'Loading…',
    rows: (): Row[] => [
      ...(data.environments.get() ?? []).map((env) => ({
        label: env.name,
        value: env.repos.map((repo) => repo.fullName).join(', ') || 'no repo',
        run: () => editEnvironment(app, env.id),
      })),
      { label: `${pink('+')} New environment`, run: () => newEnvironment(app, (made) => editEnvironment(app, made.id)) },
    ],
  })
