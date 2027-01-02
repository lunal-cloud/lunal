import { api, SLOW } from '../api/client.js'
import type { Connector, Credential, CredentialKind } from '../api/types.js'
import { data } from '../data.js'
import { dim, green, pink, red } from '../tui/style.js'
import { clean, wrap } from '../tui/text.js'
import type { App } from './app.js'
import type { FormField } from './overlays.js'
import { Page, type Row } from './page.js'
import { providerName } from './picks.js'
import { signInAgent } from './system.js'

/* Connecting an agent or a sandbox provider, and looking after those connected. */

const fieldsOf = (connector: Connector, keep = false): FormField[] =>
  connector.fields.map((field) => ({
    key: field.key,
    label: field.label,
    secret: field.secret,
    required: field.required && !keep,
    placeholder: field.placeholder,
    help: field.help,
    options: field.options,
    multiline: field.long,
    showWhen: field.showWhen,
  }))
const filled = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value))

const save = async (
  app: App,
  kind: CredentialKind,
  connector: Connector,
  fields: Record<string, string>,
  then?: (key: Credential) => void,
) => {
  const key = await api.post<Credential>('/credentials', { kind, provider: connector.id, fields }, SLOW)
  data.credentials.change((list) => [...list, key])
  void data.credentials.again()
  app.say(`${connector.name} is connected`, 'ok')
  then?.(key)
}

const withKey = (app: App, kind: CredentialKind, connector: Connector, then?: (key: Credential) => void) =>
  app.form({
    title: `Connect ${connector.name}`,
    text: `${connector.description}\nKeys: ${connector.keysUrl}`,
    action: 'Connect',
    fields: fieldsOf(connector),
    onSubmit: (values) => save(app, kind, connector, filled(values), then),
  })

/** The login for a plan: signs in right here, or takes one that's pasted. */
const planLogin = (app: App, connector: Connector, use: (login: string) => Promise<unknown>) => {
  const { subscription } = connector
  if (!subscription) return
  const agent = /login\s+([\w-]+)/.exec(subscription.command)?.[1] ?? connector.id
  const paste = () =>
    app.form({
      title: subscription.label,
      text: `On any computer, run:\n${subscription.command}\nand paste what it prints.`,
      action: 'Connect',
      fields: [
        { key: 'login', label: subscription.field.label, required: true, secret: true, multiline: false, help: subscription.field.help },
      ],
      onSubmit: ({ login }) => use(login!),
    })
  app.pick({
    title: subscription.label,
    items: () => [
      {
        label: 'Sign in here',
        hint: 'opens your browser',
        run: () =>
          void app.attempt(async () => {
            const login = await signInAgent(app.terminal, agent)
            if (!login) return app.say('Sign-in stopped')
            app.say(`Checking your ${connector.name} login…`)
            await use(login)
          }),
      },
      { label: 'Paste a login from another computer', run: paste },
    ],
  })
}

export const connect = (app: App, kind: CredentialKind, connector: Connector, then?: (key: Credential) => void) => {
  const { subscription } = connector
  if (!subscription) return withKey(app, kind, connector, then)
  app.pick({
    title: `Connect ${connector.name}`,
    items: () => [
      {
        label: subscription.label,
        hint: 'the plan you have',
        run: () => planLogin(app, connector, (login) => save(app, kind, connector, { [subscription.field.key]: login }, then)),
      },
      { label: 'Use an API key', hint: 'pay as you go', run: () => withKey(app, kind, connector, then) },
    ],
  })
}

const refresh = () => void data.credentials.again()

const manage = (app: App, key: Credential, connector: Connector | undefined) => {
  const name = providerName(key.provider)
  app.pick({
    title: `${name} · ${key.label}`,
    items: () => [
      {
        label: 'Check it',
        run: () =>
          void app.attempt(async () => {
            app.say('Checking…')
            const checked = await api.post<Credential>(`/credentials/${key.id}/verify`, {}, SLOW)
            refresh()
            if (checked.status === 'VALID') app.say(`${name} works`, 'ok')
            else app.say(checked.lastError ?? `${name} refused the key`, 'error')
          }),
      },
      {
        label: 'Rename',
        run: () =>
          app.ask('Rename', {
            value: key.label,
            onSubmit: async (label) => {
              await api.patch(`/credentials/${key.id}`, { label })
              refresh()
            },
          }),
      },
      ...(connector
        ? [
            {
              label: 'Replace the key',
              run: () =>
                app.form({
                  title: `New key for ${key.label}`,
                  text: connector.keysUrl,
                  action: 'Save',
                  fields: fieldsOf(connector),
                  onSubmit: async (values) => {
                    await api.patch(`/credentials/${key.id}`, { fields: filled(values) }, SLOW)
                    refresh()
                    app.say('Saved', 'ok')
                  },
                }),
            },
          ]
        : []),
      ...(connector?.subscription
        ? [
            {
              label: 'Sign in again',
              hint: connector.subscription.label,
              run: () =>
                planLogin(app, connector, async (login) => {
                  await api.patch(`/credentials/${key.id}`, { fields: { [connector.subscription!.field.key]: login } }, SLOW)
                  refresh()
                  app.say('Signed in again', 'ok')
                }),
            },
          ]
        : []),
      {
        label: 'Show what’s saved',
        run: () =>
          void app.attempt(async () => {
            const fields = await api.get<Record<string, unknown>>(`/credentials/${key.id}/reveal`)
            app.read(key.label, (columns) =>
              Object.entries(fields).flatMap(([field, value]) => [dim(field), ...wrap(clean(String(value)), columns), '']),
            )
          }),
      },
      {
        label: 'Disconnect',
        run: () =>
          app.confirm({
            title: `Disconnect ${key.label}?`,
            text:
              key.kind === 'SANDBOX'
                ? 'Its sandboxes are deleted too, with anything not pushed.'
                : 'Threads that use it need another login to go on.',
            action: 'Disconnect',
            danger: true,
            onConfirm: async () => {
              await api.delete(`/credentials/${key.id}`, key.kind === 'SANDBOX' ? { destroySandboxes: true } : undefined, SLOW)
              data.credentials.change((list) => list.filter((one) => one.id !== key.id))
              refresh()
              void data.tasks.again()
            },
          }),
      },
    ],
  })
}

export const connectionsPage = (app: App, kind: CredentialKind) => {
  const connectors = (): Connector[] => (kind === 'AGENT' ? data.agents.get() : data.providers.get()) ?? []
  return new Page({
    title: kind === 'AGENT' ? 'Agents' : 'Sandbox providers',
    rows: (): Row[] => {
      const keys = (data.credentials.get() ?? []).filter((key) => key.kind === kind)
      return [
        ...keys.map((key) => {
          const windows = key.limits?.windows.map((window) => `${window.label} ${Math.round(window.usedPercent)}%`).join(', ')
          return {
            section: 'Connected',
            label: `${key.status === 'VALID' ? green('●') : red('●')} ${providerName(key.provider)}`,
            value: [key.label, key.hint].filter(Boolean).join('  '),
            about: key.status === 'VALID' ? windows : (key.lastError ?? 'The key doesn’t work any more.'),
            run: () =>
              manage(
                app,
                key,
                connectors().find((one) => one.id === key.provider),
              ),
          }
        }),
        ...connectors().map((connector) => ({
          section: 'Connect',
          label: `${pink('+')} ${connector.name}`,
          value: connector.description,
          run: () => connect(app, kind, connector),
        })),
      ]
    },
    empty: () => 'Loading…',
  })
}

/** GitHub: connected in the browser, where it has to be allowed. */
export const githubPage = (app: App) =>
  new Page({
    title: 'GitHub',
    rows: (): Row[] => {
      const github = data.github.get()
      if (!github) return []
      if (!github.configured) return [{ label: 'GitHub isn’t set up on this server.' }]
      if (!github.connected)
        return [
          {
            label: `${pink('+')} Connect GitHub`,
            about: 'Opens your browser. Come back here when it says it’s connected.',
            run: () => void app.browse(github.connectUrl),
          },
        ]
      return [
        {
          section: 'Account',
          label: `${green('●')} ${github.account.login}`,
          value: github.needsReconnect ? 'sign in again' : 'connected',
          run: () => void app.browse(github.connectUrl),
        },
        ...github.installations.map((one) => ({
          section: 'Repositories',
          label: one.account,
          value: one.repositorySelection === 'all' ? 'all repositories' : 'chosen repositories',
          about: 'Enter changes which ones, on GitHub.',
          run: () => void app.browse(one.settingsUrl),
        })),
        { section: 'More', label: 'Add another account or organization', run: () => void app.browse(github.installUrl) },
        {
          section: 'More',
          label: 'Disconnect GitHub',
          run: () =>
            app.confirm({
              title: 'Disconnect GitHub?',
              text: 'Agents can’t read or push your repos until it’s connected again.',
              action: 'Disconnect',
              danger: true,
              onConfirm: async () => {
                await api.delete('/github')
                void data.github.again()
              },
            }),
        },
      ]
    },
    empty: () => data.github.error ?? 'Loading…',
    keys: { r: () => void data.github.again() },
    hints: () => [
      ['enter', 'open'],
      ['r', 'refresh'],
      ['esc', 'back'],
    ],
  })
