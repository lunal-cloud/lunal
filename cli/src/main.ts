#!/usr/bin/env node
import { setToken } from './api/client.js'
import { saveAccount, savedAccount } from './config.js'

/* `lunal`: the app, in this terminal. With a command: that, and no app. */

declare const VERSION: string

const HELP = `Lunal in your terminal: run your coding agents in the cloud.

Usage: lunal [thread]        Opens Lunal (on a thread, by its id or link)
       lunal login           Signs this terminal in
       lunal logout          Signs it out
       lunal login <agent>   Signs an agent in with your own plan, and prints
                             the login to paste into Lunal: claude, codex, gemini…

Options:
  -h, --help      This
  -v, --version   Lunal's version

Once it's open, ctrl+k has everything.
LUNAL_API_URL points it at a Lunal of your own.`

const say = (text: string) => process.stdout.write(`${text}\n`)

const openApp = async (thread?: string) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('Lunal opens in a terminal. Run `lunal --help` for what else it does.\n')
    process.exitCode = 1
    return
  }
  for (;;) {
    if (!savedAccount()) {
      const { signIn } = await import('./app/sign-in.js')
      if (!(await signIn())) {
        process.exitCode = 1
        return
      }
    }
    const { start } = await import('./app/start.js')
    if (!(await start(thread))) return
    say('This terminal was signed out. Sign in again to go on.')
  }
}

const main = async () => {
  const args = process.argv.slice(2)
  const [command, ...rest] = args
  const wantsHelp = args.includes('--help') || args.includes('-h')
  if (command === 'login' && rest.some((arg) => !arg.startsWith('-'))) return (await import('./agent-login.js')).agentLogin(args)
  if (command === '--version' || command === '-v') return say(VERSION)
  if (wantsHelp || command === 'help') return say(HELP)
  if (command === 'login') {
    const { signIn } = await import('./app/sign-in.js')
    if (!(await signIn())) process.exitCode = 1
    return
  }
  if (command === 'logout') {
    const account = savedAccount()
    if (!account) return say('This terminal isn’t signed in.')
    setToken(account.token)
    const { api } = await import('./api/client.js')
    await api.delete('/cli/session').catch(() => {})
    saveAccount(null)
    return say('Signed out.')
  }
  // A thread, by its id or its link in the web app.
  const thread = command && /(?:^|\/tasks\/)([a-z0-9]{20,40})(?:[/?#].*)?$/.exec(command)?.[1]
  if (command && !thread) {
    process.stderr.write(`Lunal doesn’t know “${command}”.\n\n${HELP}\n`)
    process.exitCode = 1
    return
  }
  await openApp(thread)
}

// Requests still open (the alerts stream) mustn't keep it from closing.
void main().then(
  () => process.stdout.write('', () => process.exit()),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  },
)
