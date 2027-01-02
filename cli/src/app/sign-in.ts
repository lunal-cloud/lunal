import { hostname, userInfo } from 'node:os'
import { api, ApiError, messageOf, setToken } from '../api/client.js'
import { API, saveAccount } from '../config.js'
import { bold, dim, green, pink, red } from '../tui/style.js'
import { openPage } from './system.js'

/* Signing this terminal in: a page in the browser where they're signed in, and a code to compare. */

const say = (text = '') => process.stdout.write(`${text}\n`)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** What this terminal is called in Settings → Account. */
const terminalName = () => {
  const host = hostname().replace(/\.local$/, '')
  try {
    return `${userInfo().username} on ${host}`.slice(0, 80)
  } catch {
    return host.slice(0, 80) || 'Terminal'
  }
}

/** True once signed in. */
export const signIn = async (): Promise<boolean> => {
  say()
  say(`  ${bold(pink('Lunal'))} ${dim('your coding agents, in the cloud')}`)
  say()
  for (;;) {
    try {
      const login = await api.post<{ secret: string; code: string; url: string; web: string }>('/cli/login', { name: terminalName() })
      const opened = await openPage(login.url)
      say(opened ? '  Approve this terminal in the browser window that just opened.' : '  Open this page in your browser to sign in:')
      say(`  ${dim(login.url)}`)
      say()
      say(`  It should show this code:  ${bold(login.code)}`)
      say()
      process.stdout.write(`  ${dim('Waiting for you…')}`)
      for (let failures = 0; ;) {
        try {
          const { token } = await api.post<{ token: string | null }>('/cli/token', { secret: login.secret }, 40_000)
          failures = 0
          if (!token) {
            // Normally held open till they answer; never asked in a tight loop.
            await wait(1000)
            continue
          }
          setToken(token)
          saveAccount({ token, web: login.web })
          process.stdout.write(`\r\x1b[K  ${green('✓')} Signed in\n`)
          return true
        } catch (error) {
          // Refused or too late; anything else is the connection, which may come back.
          if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) throw error
          if (++failures > 20) throw error
          await wait(2000)
        }
      }
    } catch (error) {
      process.stdout.write('\r\x1b[K')
      if (error instanceof ApiError && error.code === 'login_ended')
        say(`  ${red('✗')} That sign-in was refused, or ran out. Run ${bold('lunal')} to try again.`)
      else say(`  ${red('✗')} ${messageOf(error)}${API === 'https://api.lunal.cloud' ? '' : dim(`  (${API})`)}`)
      return false
    }
  }
}
