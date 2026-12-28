import { shortAge } from './time'

/** "Online", or "Offline, last seen 3h ago". */
export const machineState = (machine: { online: boolean; lastSeenAt: string }, now = Date.now()) => {
  if (machine.online) return 'Online'
  const age = shortAge(machine.lastSeenAt, now)
  return `Offline, last seen ${age === 'now' ? 'just now' : `${age} ago`}`
}

/** Minutes and seconds until then: "9:42"; "0:00" once it's past. */
export const timeLeft = (iso: string, now = Date.now()) => {
  const seconds = Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
