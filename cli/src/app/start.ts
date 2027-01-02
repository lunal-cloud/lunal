import { api, setToken } from '../api/client.js'
import { saveAccount, savedAccount } from '../config.js'
import { data, onSignedOut } from '../data.js'
import { bold, dim, pink } from '../tui/style.js'
import { App } from './app.js'
import { TaskView, taskActions } from './chat.js'
import { HomeView } from './home.js'
import type { PickItem } from './overlays.js'
import { feedback, settingsPage } from './settings.js'

const KEYS: [string, [string, string][]][] = [
  [
    'Anywhere',
    [
      ['ctrl+k', 'everything you can do, and where you can go'],
      ['ctrl+n', 'new task'],
      ['ctrl+p', 'find a thread, or something said in one'],
      ['tab', 'the list of threads'],
      ['ctrl+b', 'show or hide that list'],
      ['esc', 'back'],
      ['ctrl+c ctrl+c', 'quit (agents keep working)'],
    ],
  ],
  [
    'Writing',
    [
      ['enter', 'send'],
      ['shift+enter', 'new line (ctrl+j or \\ then enter where that doesn’t work)'],
      ['/', 'commands: Lunal’s and the agent’s'],
      ['@', 'a file in the sandbox'],
      ['ctrl+v', 'attach the picture you copied; or drop one here'],
      ['shift+tab', 'full access, ask first, plan only'],
      ['↓', 'agent, model, effort and the rest'],
      ['↑', 'what you sent before'],
    ],
  ],
  [
    'In a thread',
    [
      ['enter', 'while it works: steer it at its next step'],
      ['ctrl+s', 'while it works: drop what it’s doing for this'],
      ['esc esc', 'stop the agent'],
      ['ctrl+o', 'show or fold everything it did'],
      ['ctrl+t', 'a terminal in the sandbox; ctrl+] comes back'],
      ['ctrl+g', 'what changed: review, commit, push'],
      ['ctrl+f', 'files'],
      ['ctrl+y', 'copy the last reply'],
      ['pgup pgdn', 'scroll (or shift+↑↓, or the wheel)'],
      ['shift+← →', 'the chat before or after'],
    ],
  ],
]

/** Opens the app, until they quit. True when it closed because they're signed out. */
export const start = async (taskId?: string): Promise<boolean> => {
  setToken(savedAccount()!.token)
  const app = new App()
  let signedOut = false
  const signOut = () => {
    if (signedOut) return
    signedOut = true
    saveAccount(null)
    app.quit()
  }
  onSignedOut(signOut)
  // However this ends, the terminal is theirs again.
  const crash = (error: unknown) => {
    app.terminal.stop()
    console.error(error instanceof Error ? (error.stack ?? error.message) : error)
    process.exit(1)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  for (const signal of ['SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      app.terminal.stop()
      process.exit(0)
    })

  const help = () =>
    app.read('Keys', () =>
      KEYS.flatMap(([title, keys]) => [bold(title), ...keys.map(([key, what]) => `  ${pink(key.padEnd(15))}${what}`), '']).concat(
        dim('Everything a thread can do is in its / menu, and in ctrl+k.'),
      ),
    )
  let quitting = false
  app.pages = {
    newTask: () => app.start(new HomeView(app)),
    task: (id, chatId, messageId) => app.start(new TaskView(app, id, chatId, messageId)),
    settings: () =>
      app.open(
        settingsPage(app, () => {
          quitting = true
          void api
            .delete('/cli/session')
            .catch(() => {})
            .finally(signOut)
        }),
      ),
    help,
    commands: (): PickItem[] => [
      { section: 'Lunal', label: 'New task', hint: 'ctrl+n', run: () => app.pages.newTask() },
      { section: 'Lunal', label: 'Search threads', hint: 'ctrl+p', run: () => app.pickThread() },
      {
        section: 'Lunal',
        label: 'Settings',
        words: 'connections agents sandbox github environments account plan',
        run: () => app.pages.settings(),
      },
      { section: 'Lunal', label: 'Keys', hint: 'f1', words: 'help shortcuts', run: help },
      { section: 'Lunal', label: 'Send feedback', words: 'bug report', run: () => feedback(app) },
      { section: 'Lunal', label: 'Quit', hint: 'agents keep working', run: () => app.quit() },
      ...(data.tasks.data ?? []).map((task) => ({
        section: 'Threads',
        label: task.title,
        hint: task.repoFullName.split('/').pop(),
        run: () => app.pages.task(task.id),
      })),
    ],
  }
  app.taskKey = (name, id) => {
    const task = data.tasks.data?.find((one) => one.id === id)
    const action = { p: ['pin', 'unpin'], r: ['rename'], a: ['archive'], d: ['delete'] }[name]
    if (task && action)
      taskActions(app, task)
        .find((one) => action.includes(one.name))
        ?.run()
  }

  // What the first screens need, asked for together.
  for (const query of [data.me, data.tasks, data.credentials, data.environments, data.settings, data.providers, data.agents])
    void query.refresh()
  if (taskId) app.pages.task(taskId)
  else app.pages.newTask()
  await app.run()
  return signedOut && !quitting
}
