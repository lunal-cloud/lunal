import type { MachineFacts } from '@lunal/shared'
import type { Box } from './command.js'

const GB = 1024 ** 3
const MIN_MEMORY_GB = 4

/** What this machine has. Memory is rounded up: a 16 GB machine reports a little less. */
export const factsOf = (box: Box): MachineFacts => ({
  hostname: box.hostname.trim().slice(0, 60) || 'machine',
  cpus: Math.max(1, box.cpus),
  memoryGB: Math.ceil(box.memoryBytes / GB),
})

/** Whether tasks can run here. Throws with how to fix it. */
export const checkBox = async (box: Box) => {
  if (box.platform !== 'linux') throw new Error('Your own machine has to run Linux. Run this command on the Linux machine you want to use.')
  if (box.arch !== 'x64') throw new Error(`Lunal’s sandbox image needs an x64 (Intel or AMD) machine. This one is ${box.arch}.`)
  const { memoryGB } = factsOf(box)
  if (memoryGB < MIN_MEMORY_GB) throw new Error(`Tasks need at least ${MIN_MEMORY_GB} GB of memory. This machine has ${memoryGB} GB.`)
  await checkDocker(box)
}

const checkDocker = async (box: Box) => {
  const { code, stdout, stderr } = await box
    .docker(['version', '--format', '{{.Server.Os}}'])
    .catch((error: Error) => ({ code: 1, stdout: '', stderr: error.message }))
  if (code === 0 && stdout.trim() === 'linux') return
  if (/ENOENT/.test(stderr))
    throw new Error('Docker isn’t installed. Install Docker Engine (https://docs.docker.com/engine/install/) and run this again.')
  if (/permission denied/i.test(stderr)) {
    throw new Error(
      'You can’t use Docker as this user. Run `sudo usermod -aG docker $USER`, sign out and back in, then run this again. (That gives this user root-level access to the machine.)',
    )
  }
  throw new Error(`Docker isn’t answering. Start it with \`sudo systemctl start docker\` and run this again.\n${stderr.trim()}`.trim())
}
