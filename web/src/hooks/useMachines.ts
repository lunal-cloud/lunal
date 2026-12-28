import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import api from '@/lib/api'
import { apiErrorCode } from '@/lib/apiError'

export interface Pairing {
  id: string
  /** What to run on the machine, code included. */
  command: string
  expiresAt: string
}

export interface PairingStatus {
  status: 'waiting' | 'paired' | 'expired'
  /** The machine's credential, once paired. */
  credentialId: string | null
}

/**
 * A new pairing code: one each time the form opens, and on `renew`. For a new
 * machine, or with a credential to pair that machine again.
 */
export const usePairing = (credentialId: string | undefined) => {
  const { data, error, isPending, mutate } = useMutation({
    mutationFn: async (id: string | undefined) => (await api.post('/machines/pairings', { credentialId: id })).data.data as Pairing,
  })
  useEffect(() => {
    // Each request cancels the last one's code, so only one goes out: React's strict mode mounts twice
    // in a row, and the first is called off before its turn comes.
    const timer = setTimeout(() => mutate(credentialId))
    return () => clearTimeout(timer)
  }, [credentialId, mutate])
  return { data, error, isPending, renew: () => mutate(credentialId) }
}

/** Whether the code was used. The server holds each request until it is, or about 25 seconds. */
export const usePairingStatus = (pairingId: string | undefined) =>
  useQuery({
    queryKey: ['machine-pairing-status', pairingId],
    queryFn: async ({ signal }) =>
      (await api.get(`/machines/pairings/${pairingId}`, { timeout: 40_000, signal })).data.data as PairingStatus,
    enabled: !!pairingId,
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      if (state.data && state.data.status !== 'waiting') return false
      if (state.error) return apiErrorCode(state.error) === 'not_found' ? false : 5_000
      return 500
    },
    // You're in the machine's terminal meanwhile.
    refetchIntervalInBackground: true,
  })
