import { api, SLOW } from '../api/client.js'
import type { Settings } from '../api/types.js'
import { API, prefs, savedAccount, savePrefs } from '../config.js'
import { data, optimistic } from '../data.js'
import { dim, green, red, yellow } from '../tui/style.js'
import { oneLine } from '../tui/text.js'
import { age, type App } from './app.js'
import { connectionsPage, githubPage } from './connections.js'
import { environmentsPage } from './environments.js'
import { pickAccess, pickAgent, pickEffort, pickModel, pickSandbox } from './menus.js'
import { Page, type Row } from './page.js'
import { accessLabel, agentFor, effortLabel, effortsOf, keyLabel, keysOf, machineLabel, modelOf, providerName } from './picks.js'

const onOff = (on: boolean) => (on ? 'on' : 'off')

const save = (change: Partial<Omit<Settings, 'defaults'>> & { defaults?: Partial<Settings['defaults']> }) =>
  optimistic(
    data.settings,
    (now) => ({ ...now, ...change, defaults: { ...now.defaults, ...change.defaults } }),
    () => api.patch('/settings', change),
  )

const inWeb = (app: App, path: string, what?: string) => {
  const web = savedAccount()?.web.replace(/\/$/, '')
  if (web) void app.browse(`${web}${path}`, what)
}

const priceText = (price: { amount: number; currency: string } | null | undefined) =>
  price
    ? new Intl.NumberFormat('en', { style: 'currency', currency: price.currency, minimumFractionDigits: 0 }).format(price.amount / 100)
    : ''

const buy = (app: App) =>
  void app.attempt(async () => {
    const { url } = await api.post<{ url: string }>('/billing/checkout')
    await app.browse(url, 'Finish buying in your browser, then come back')
  })

/** A task was refused because there's no plan. */
export const planNeeded = (app: App) => {
  void data.billing.again()
  app.pick({
    title: 'Starting tasks needs a plan',
    items: () => [
      { label: 'Buy Lunal', hint: [priceText(data.billing.get()?.price), 'once'].filter(Boolean).join(' '), run: () => buy(app) },
      { label: 'I’m a student', hint: 'free for a year', run: () => inWeb(app, '/settings/plan') },
    ],
  })
}

const sandboxesPage = (app: App) =>
  new Page({
    title: 'Running sandboxes',
    empty: () => data.sandboxes.error ?? (data.sandboxes.data ? 'None are running.' : 'Loading…'),
    rows: (): Row[] =>
      (data.sandboxes.get() ?? []).map((one) => ({
        label: `${one.status === 'RUNNING' ? green('●') : one.status === 'ERROR' ? red('●') : dim('○')} ${one.task ? oneLine(one.task.title) : one.purpose === 'warm' ? 'Kept ready for your next task' : one.purpose === 'snapshot' ? 'Saving an environment’s setup' : 'Sandbox'}`,
        value: `${providerName(one.provider)}  ${one.status.toLowerCase()}  ${age(one.lastActiveAt)}`,
        about: one.lastError ?? undefined,
        run: () => one.task && app.pages.task(one.task.id),
        keys: {
          d: () =>
            app.confirm({
              title: 'Delete this sandbox?',
              text: 'Anything in it that isn’t pushed goes. Its thread stays.',
              action: 'Delete',
              danger: true,
              onConfirm: async () => {
                await optimistic(
                  data.sandboxes,
                  (list) => list.filter((other) => other.id !== one.id),
                  () => api.delete(`/sandboxes/${one.id}`, undefined, SLOW),
                )
                if (one.task) void data.task(one.task.id).again()
              },
            }),
        },
      })),
    keys: {
      r: () =>
        void app.attempt(async () => {
          await api.post('/sandboxes/sync', {}, SLOW)
          await data.sandboxes.again()
        }, 'Up to date'),
    },
    hints: () => [
      ['enter', 'open thread'],
      ['d', 'delete'],
      ['r', 'refresh'],
      ['esc', 'back'],
    ],
  })

const archivedPage = (app: App) =>
  new Page({
    title: 'Archived threads',
    empty: () => (data.archived.data ? 'Nothing is archived.' : 'Loading…'),
    rows: (): Row[] => {
      const restore = (id: string) =>
        void app.attempt(async () => {
          await optimistic(
            data.archived,
            (list) => list.filter((one) => one.id !== id),
            () => api.patch(`/tasks/${id}`, { archived: false }),
          )
          void data.tasks.again()
        }, 'Back in your threads')
      return (data.archived.get() ?? []).map((task) => ({
        label: task.title,
        value: `${task.repoFullName.split('/').pop() ?? ''} ${age(task.updatedAt)}`,
        run: () => app.pages.task(task.id),
        keys: { u: () => restore(task.id) },
      }))
    },
    hints: () => [
      ['enter', 'open'],
      ['u', 'bring back'],
      ['esc', 'back'],
    ],
  })

export const feedback = (app: App, kind: 'FEEDBACK' | 'BUG' = 'FEEDBACK') =>
  app.form({
    title: 'Tell us',
    action: 'Send',
    fields: [
      {
        key: 'kind',
        label: 'What is it?',
        value: kind,
        options: [
          { value: 'FEEDBACK', label: 'An idea or a thought' },
          { value: 'BUG', label: 'Something’s broken' },
        ],
      },
      { key: 'message', label: 'Message', required: true, multiline: true },
    ],
    onSubmit: async ({ kind: picked, message }) => {
      await api.post('/feedback', { kind: picked, message, page: 'cli' })
      app.say('Sent. Thank you!', 'ok')
    },
  })

export const settingsPage = (app: App, signOut: () => void) =>
  new Page({
    title: 'Settings',
    empty: () => data.settings.error ?? 'Loading…',
    rows: (): Row[] => {
      const settings = data.settings.get()
      const me = data.me.get()
      const { defaults } = settings ?? {}
      const agents = keysOf('AGENT')
      const sandboxes = keysOf('SANDBOX')
      const agentKey = agents.find((key) => key.id === defaults?.agentCredentialId) ?? agents[0]
      const sandboxKey = sandboxes.find((key) => key.id === defaults?.sandboxCredentialId) ?? sandboxes[0]
      const agent = agentFor(agentKey?.id)
      const model = modelOf(agent, defaults?.model)
      const { efforts, effort } = effortsOf(agent, model, defaults?.effort)
      const sizes = (sandboxKey && data.sizes(sandboxKey.id).get()?.sizes) ?? []
      const size = sizes.find((one) => one.id === defaults?.size)
      const number = (key: 'sandboxIdleMinutes' | 'sandboxDeleteDays', title: string, unit: string) => () => {
        const { min, max } = settings!.limits[key]
        app.ask(title, {
          value: String(settings![key]),
          text: `From ${min} to ${max} ${unit}.`,
          onSubmit: async (typed) => {
            const value = Number(typed)
            if (!Number.isInteger(value) || value < min || value > max) throw new Error(`It can be ${min} to ${max} ${unit}.`)
            await save({ [key]: value })
          },
        })
      }
      const set = (change: Partial<Settings['defaults']>) => void app.attempt(() => save({ defaults: change }))
      const saved: Row[] = settings
        ? [
            {
              section: 'New tasks start with',
              label: 'Agent',
              value: agentKey ? keyLabel(agentKey) : 'none',
              run: () => pickAgent(app, agentKey?.id, (agentCredentialId) => set({ agentCredentialId, model: null, effort: null })),
            },
            {
              section: 'New tasks start with',
              label: 'Model',
              value: model?.label ?? 'the agent’s own',
              run: () => pickModel(app, agent?.models ?? [], model?.id, (picked) => set({ model: picked })),
            },
            {
              section: 'New tasks start with',
              label: 'Effort',
              value: effort ? effortLabel(effort) : 'none',
              run: () => pickEffort(app, efforts, effort, (picked) => set({ effort: picked })),
            },
            {
              section: 'New tasks start with',
              label: 'Sandbox',
              value: sandboxKey ? keyLabel(sandboxKey) : 'none',
              run: () => pickSandbox(app, sandboxKey?.id, (sandboxCredentialId) => set({ sandboxCredentialId, size: null })),
            },
            {
              section: 'New tasks start with',
              label: 'Machine',
              value: size ? machineLabel(size) : 'the provider’s own',
              run: () =>
                app.pick({
                  title: 'Machine',
                  empty: 'This provider has one size.',
                  items: () =>
                    sizes.map((one) => ({
                      label: machineLabel(one),
                      hint: one.unavailable,
                      off: !!one.unavailable,
                      current: one.id === size?.id,
                      run: () => set({ size: one.id }),
                    })),
                }),
            },
            {
              section: 'Tasks',
              label: 'Get sandboxes ready while you type',
              value: onOff(settings.prepareAhead),
              run: () => void app.attempt(() => save({ prepareAhead: !settings.prepareAhead })),
            },
            {
              section: 'Tasks',
              label: 'Put a sandbox to sleep after',
              value: `${settings.sandboxIdleMinutes} minutes`,
              run: number('sandboxIdleMinutes', 'Minutes without use', 'minutes'),
            },
            {
              section: 'Tasks',
              label: 'Delete a sleeping sandbox after',
              value: `${settings.sandboxDeleteDays} days`,
              run: number('sandboxDeleteDays', 'Days asleep', 'days'),
            },
            {
              section: 'Tasks',
              label: 'New branches start with',
              value: settings.branchPrefix || 'nothing',
              run: () =>
                app.ask('Branch prefix', {
                  value: settings.branchPrefix,
                  required: false,
                  onSubmit: (branchPrefix) => save({ branchPrefix }),
                }),
            },
          ]
        : []
      const billing = data.billing.get()
      return [
        {
          section: 'Connections',
          label: 'Agents',
          value: agents.length ? agents.map(keyLabel).join(', ') : yellow('none yet'),
          run: () => app.open(connectionsPage(app, 'AGENT')),
        },
        {
          section: 'Connections',
          label: 'Sandbox providers',
          value: sandboxes.length ? sandboxes.map(keyLabel).join(', ') : yellow('none yet'),
          run: () => app.open(connectionsPage(app, 'SANDBOX')),
        },
        {
          section: 'Connections',
          label: 'GitHub',
          value: ((github) =>
            !github ? '' : !github.configured ? 'not set up' : github.connected ? github.account.login : yellow('not connected'))(
            data.github.get(),
          ),
          run: () => app.open(githubPage(app)),
        },
        {
          section: 'Connections',
          label: 'Environments',
          value: String(data.environments.get()?.length ?? ''),
          run: () => app.open(environmentsPage(app)),
        },
        ...saved,
        { section: 'Threads', label: 'Running sandboxes', run: () => app.open(sandboxesPage(app)) },
        { section: 'Threads', label: 'Archived threads', run: () => app.open(archivedPage(app)) },
        {
          section: 'This terminal',
          label: 'Access',
          value: accessLabel(),
          about: 'What agents may do without asking, in what you start from here.',
          run: () => pickAccess(app),
        },
        {
          section: 'This terminal',
          label: 'Sounds',
          value: onOff(prefs.sounds),
          about: 'The terminal’s bell: once when an agent is done, twice when it needs you.',
          run: () => savePrefs({ sounds: !prefs.sounds }),
        },
        {
          section: 'This terminal',
          label: 'Mouse',
          value: onOff(prefs.mouse),
          about: 'Scroll and click. Hold Option (Shift on some terminals) to select text, or turn it off.',
          run: () => {
            savePrefs({ mouse: !prefs.mouse })
            app.terminal.setMouse(prefs.mouse)
          },
        },
        {
          section: 'Account',
          label: 'Plan',
          value: !billing
            ? ''
            : !billing.enabled
              ? 'everything is free on this server'
              : billing.studentUntil
                ? 'student'
                : billing.licensed
                  ? 'yours'
                  : yellow('none yet'),
          run: () => {
            if (!billing?.enabled) return
            if (!billing.licensed) return planNeeded(app)
            if (billing.studentUntil) return inWeb(app, '/settings/plan')
            void app.attempt(async () =>
              app.browse((await api.post<{ url: string }>('/billing/portal')).url, 'Your receipts are open in your browser'),
            )
          },
        },
        { section: 'Account', label: 'Name, email and password', value: me?.email ?? '', run: () => inWeb(app, '/settings/account') },
        { section: 'Account', label: 'Look, shortcuts and integrations of the web app', run: () => inWeb(app, '/settings') },
        { section: 'Account', label: 'Send feedback', run: () => feedback(app) },
        {
          section: 'Account',
          label: 'Sign out',
          value: new URL(API).host,
          run: () =>
            app.confirm({
              title: 'Sign out of this terminal?',
              text: 'Your threads and agents go on without it.',
              action: 'Sign out',
              onConfirm: signOut,
            }),
        },
      ]
    },
  })
