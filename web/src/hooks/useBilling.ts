import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTheme } from 'next-themes'
import api from '@/lib/api'
import { desktop } from '@/lib/desktop'
import { initTiun, tiun, type TiunCheckout } from '@/lib/tiun'

export interface Billing {
  /** Payments are set up on this server. When false, everything is free. */
  enabled: boolean
  plan: 'selfhost'
  /** May start tasks. */
  licensed: boolean
  licensedAt: string | null
  /** They have it free as a student, until then. Null when not. */
  studentUntil: string | null
  /** In the currency's smallest unit (cents), or null if it couldn't be read. */
  price: { amount: number; currency: string } | null
  /** The crossed-out price, in cents; 0 for none. */
  originalPrice: number
  /** What Tiun's checkout opens with, for buyers in a country Tiun sells to. Null: checkout is Polar's page. */
  checkout: TiunCheckout | null
  /** Polar can take the payment too, when Tiun's checkout doesn't work for them. */
  otherCheckout: boolean
  /** Who has the receipt. Null when it wasn't bought on the web. */
  paidWith: 'tiun' | 'polar' | null
}

export const BILLING_KEY = ['billing'] as const

/** The desktop app: when checkout last opened in the browser. Nothing says how it went, so the plan is checked for a while. */
let checkoutOpenedAt = -Infinity
const CHECKOUT_MS = 15 * 60_000

/** While `waiting` (back from checkout, before Polar's webhook lands), it checks every 2s. */
export const useBilling = (waiting = false) =>
  useQuery({
    queryKey: BILLING_KEY,
    queryFn: async () => (await api.get('/billing')).data.data as Billing,
    refetchInterval: (query) => ((waiting || Date.now() - checkoutOpenedAt < CHECKOUT_MS) && !query.state.data?.licensed ? 2000 : false),
  })

/** The app's theme, for Tiun's overlay. */
export const useTiunAppearance = () => (useTheme().resolvedTheme === 'dark' ? 'dark' : 'light')

/**
 * Opens checkout for the Self-host plan: Tiun's over the page where Tiun sells
 * (TiunLicenseSync then claims the purchase), else Polar's in this tab.
 * The desktop app runs no scripts of others, so there it's always a page, in the
 * user's browser (the web app's Plan page for Tiun).
 * Pass 'polar' for Polar's whatever the country. Gives Polar's address, or null for Tiun's.
 */
export const useCheckout = () => {
  const billing = useBilling()
  const appearance = useTiunAppearance()
  return useMutation({
    mutationFn: async (provider?: 'polar') => {
      const config = provider || desktop ? null : billing.data?.checkout
      if (config) {
        initTiun(config, appearance)
        await tiun.checkout({ productId: config.productId })
        return null
      }
      const url = (await api.post('/billing/checkout', { provider: desktop ? provider : 'polar' })).data.data.url as string
      if (!desktop) return url
      // Opens in the browser; this page stays, ready to ask again.
      window.location.assign(url)
      checkoutOpenedAt = Date.now()
      return null
    },
    onSuccess: (url) => {
      if (url) window.location.assign(url)
    },
  })
}

/** Sends the Tiun session to the API, which gives the plan if that Tiun account bought it. */
export const useClaimTiun = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const token = await tiun.getUserVerificationToken()
      if (!token) throw new Error('Your checkout session ended. Open checkout again to sign in.')
      await api.post('/billing/tiun', { token })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: BILLING_KEY }),
  })
}

/** Opens the receipts, on the site of whoever sold the plan, in a new tab. */
export const usePortal = () =>
  useMutation({
    mutationFn: async () => (await api.post('/billing/portal')).data.data.url as string,
    onSuccess: (url) => window.open(url, '_blank', 'noopener'),
  })

export const formatPrice = (price: Billing['price']) =>
  price ? new Intl.NumberFormat(undefined, { style: 'currency', currency: price.currency.toUpperCase() }).format(price.amount / 100) : null
