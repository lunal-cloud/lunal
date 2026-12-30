import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

export interface Billing {
  /** Payments are set up on this server. When false, everything is free. */
  enabled: boolean
  /** May start tasks. */
  licensed: boolean
  /** They have it free as a student, until then. Null when not. */
  studentUntil: string | null
  /** What it costs on the web, in the currency's smallest unit (cents). Null (or missing) if it couldn't be read. */
  price?: { amount: number; currency: string } | null
  /** The crossed-out price, in cents; 0 for none. */
  originalPrice?: number
  /** The plan in the App Store and in Google Play. Null (or missing, on an older server) when it can't be bought in that app. */
  appleProductId?: string | null
  googleProductId?: string | null
}

export const BILLING_QUERY_KEY = ['billing'] as const

export const useBilling = () => useQuery({ queryKey: BILLING_QUERY_KEY, queryFn: () => api.get<Billing>('/billing') })
