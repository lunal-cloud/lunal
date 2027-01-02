import type { QueryClient } from '@tanstack/react-query'

/** How long a picture nobody shows stays in memory, for coming back to it. */
export const BLOB_GC_MS = 5 * 60_000

/** Queries whose data is an object URL. Its bytes stay in memory until it's revoked. */
const BLOB_KEYS = new Set<unknown>(['attachment', 'background-image'])

/** Frees a picture's bytes once its query leaves the cache. */
export const freeBlobs = (client: QueryClient) => {
  client.getQueryCache().subscribe(({ type, query }) => {
    if (type !== 'removed' || !BLOB_KEYS.has(query.queryKey[0])) return
    if (typeof query.state.data === 'string') URL.revokeObjectURL(query.state.data)
  })
  return client
}
