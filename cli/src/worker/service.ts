import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Box } from './command.js'
import { VERSION } from './config.js'

/*
 * The worker as a systemd user service. It runs its own copy of this CLI: the
 * one npx ran from sits in a cache that can go at any time.
 */

const NAME = 'lunal-worker.service'
/** The worker's exit code when Lunal turned it away: starting it again wouldn't help. */
export const TURNED_AWAY = 3

const unitDir = (box: Box) => join(box.env.XDG_CONFIG_HOME || join(box.home, '.config'), 'systemd', 'user')

const must = async (box: Box, command: string, args: string[]) => {
  const { code, stderr } = await box.run(command, args)
  if (code !== 0) throw new Error(`\`${[command, ...args].join(' ')}\` failed: ${stderr.trim().slice(-500)}`)
}

/** Whether the worker was set up as a service here. */
export const hasService = (box: Box) => existsSync(join(unitDir(box), NAME))

/** Throws where there's no systemd for this user. */
export const checkSystemd = async (box: Box) => {
  if ((await box.run('systemctl', ['--user', 'show-environment'])).code !== 0) {
    throw new Error(
      'Running in the background needs systemd, which isn’t available to this user here. Run the command without --service, and keep it running your own way.',
    )
  }
}

/** Installs this version's own copy. None of its packages need their install scripts, so none run. */
export const installService = async (box: Box, dir: string) => {
  box.say(`Installing lunal-cli ${VERSION} for the background service…`)
  await must(box, 'npm', ['install', '--prefix', join(dir, 'cli'), '--ignore-scripts', '--no-audit', '--no-fund', `lunal-cli@${VERSION}`])
}

const quote = (text: string) => `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`

const unit = (box: Box, dir: string, anyImage: boolean) => {
  const main = join(dir, 'cli', 'node_modules', 'lunal-cli', 'dist', 'main.js')
  // Where docker is and which one to use, as in this shell: a service starts with neither.
  const env = ['PATH', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'].filter((name) => box.env[name] && !/[\r\n]/.test(box.env[name]))
  const command = [process.execPath, main].map((part) => quote(part).replaceAll('$', '$$$$')).join(' ')
  return `[Unit]
Description=Lunal worker: runs your Lunal tasks on this machine
StartLimitIntervalSec=0

[Service]
ExecStart=${command} worker start${anyImage ? ' --any-image' : ''}
${env.map((name) => `Environment=${quote(`${name}=${box.env[name]}`)}\n`).join('')}Restart=always
RestartSec=5
RestartPreventExitStatus=${TURNED_AWAY}

[Install]
WantedBy=default.target
`
}

/** Writes the service and starts it, now and with the machine. */
export const startService = async (box: Box, dir: string, anyImage: boolean) => {
  await mkdir(unitDir(box), { recursive: true })
  await writeFile(join(unitDir(box), NAME), unit(box, dir, anyImage))
  await must(box, 'systemctl', ['--user', 'daemon-reload'])
  await must(box, 'systemctl', ['--user', 'enable', NAME])
  await must(box, 'systemctl', ['--user', 'restart', NAME])
  box.say(`The worker is running in the background. See what it’s doing with \`journalctl --user -u ${NAME} -f\`.`)
  // By name: without one it only works from a login session, not after `su` or `sudo`.
  if ((await box.run('loginctl', ['enable-linger', box.user])).code !== 0) {
    box.say(`It stops when you sign out. To keep it running, run \`sudo loginctl enable-linger ${box.user}\`.`)
  }
}

/** Stops and removes the service, if there's one. */
export const removeService = async (box: Box) => {
  const file = join(unitDir(box), NAME)
  if (!existsSync(file)) return
  await must(box, 'systemctl', ['--user', 'disable', '--now', NAME])
  await rm(file)
  await box.run('systemctl', ['--user', 'daemon-reload'])
  // One that Lunal turned away stays listed as failed otherwise. Refused when it hadn't failed, which is fine.
  await box.run('systemctl', ['--user', 'reset-failed', NAME])
}
