import { shortAge } from './time'

/** "Online", or "Offline, last seen 3h ago", as on web (web/src/lib/machines.ts). */
export const machineState = (machine: { online: boolean; lastSeenAt: string }, now = Date.now()) => {
  if (machine.online) return 'Online'
  const age = shortAge(machine.lastSeenAt, now)
  return `Offline, last seen ${age === 'now' ? 'just now' : `${age} ago`}`
}
