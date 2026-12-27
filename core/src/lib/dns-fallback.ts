import dns, { type LookupAddress, type LookupOptions } from 'node:dns'

/*
 * When the system's DNS can't resolve a name, ask public resolvers instead.
 * Some routers and ISPs refuse to resolve certain names. Modal's sandbox exec
 * addresses (task-….w.modal.host) are one example: every command into a
 * sandbox then fails while the rest of the internet works. Node's fetch,
 * gRPC (Modal) and sockets all go through dns.lookup, so patching it here,
 * before anything connects, covers every provider. A name that resolves
 * normally never gets here.
 */

const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', '2001:4860:4860::8888']
/** getaddrinfo's codes for "couldn't resolve", as opposed to a bad argument. */
const RESOLVE_FAILED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL'])

const resolver = new dns.promises.Resolver({ timeout: 3_000, tries: 2 })
resolver.setServers(PUBLIC_RESOLVERS)

const warned = new Set<string>()

/** The name's addresses from public DNS, in dns.lookup's `all` shape. Empty if none. */
const publicLookup = async (hostname: string, family: number): Promise<LookupAddress[]> => {
  const [v4, v6] = await Promise.all([
    family === 6 ? [] : resolver.resolve4(hostname).catch(() => [] as string[]),
    family === 4 ? [] : resolver.resolve6(hostname).catch(() => [] as string[]),
  ])
  const addresses = [...v4.map((address) => ({ address, family: 4 })), ...v6.map((address) => ({ address, family: 6 }))]
  if (addresses.length && !warned.has(hostname)) {
    warned.add(hostname)
    console.warn(`[dns] this machine's DNS couldn't resolve ${hostname}; resolved it through public DNS (1.1.1.1, 8.8.8.8).`)
  }
  return addresses
}

const familyOf = (options: LookupOptions) => (options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : Number(options.family) || 0)

type Callback = (error: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void

const originalLookup = dns.lookup
const patchedLookup = (hostname: string, optionsOrCallback: unknown, maybeCallback?: Callback) => {
  const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback) as Callback
  const raw = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
  const options: LookupOptions = typeof raw === 'number' ? { family: raw } : ((raw ?? {}) as LookupOptions)

  originalLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (!error) {
      if (options.all) return callback(null, addresses)
      return callback(null, addresses[0]?.address, addresses[0]?.family)
    }
    if (!RESOLVE_FAILED.has(error.code ?? '')) return callback(error)
    publicLookup(hostname, familyOf(options)).then(
      (found) => {
        if (!found.length) return callback(error)
        if (options.all) return callback(null, found)
        callback(null, found[0]!.address, found[0]!.family)
      },
      () => callback(error),
    )
  })
}
// Node's promisify metadata keeps lookup's address and family together.
for (const symbol of Object.getOwnPropertySymbols(originalLookup)) {
  Object.defineProperty(patchedLookup, symbol, Object.getOwnPropertyDescriptor(originalLookup, symbol)!)
}
;(dns as { lookup: unknown }).lookup = patchedLookup

const originalPromiseLookup = dns.promises.lookup
;(dns.promises as { lookup: unknown }).lookup = async (hostname: string, raw?: number | LookupOptions) => {
  const options: LookupOptions = typeof raw === 'number' ? { family: raw } : (raw ?? {})
  try {
    return await originalPromiseLookup(hostname, options)
  } catch (error) {
    if (!RESOLVE_FAILED.has((error as NodeJS.ErrnoException).code ?? '')) throw error
    const found = await publicLookup(hostname, familyOf(options)).catch(() => [])
    if (!found.length) throw error
    return options.all ? found : found[0]!
  }
}
