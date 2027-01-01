import { useAuth } from '@clerk/expo'
import { useQueryClient } from '@tanstack/react-query'
import type { Product, Purchase, PurchaseConfirmation, PurchaseFlow, PurchaseFlowStatus } from 'expo-iap'
import { createContext, type ReactNode, use, useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { type Billing, BILLING_QUERY_KEY, useBilling } from '@/hooks/useBilling'
import { api, apiErrorCode } from '@/lib/api'
import { STORE, storeProductId } from '@/lib/store'

type Store = typeof import('expo-iap')
interface Shop {
  store: Store
  flow: PurchaseFlow<Purchase>
  product: Product
}

/** How buying or restoring ended. `none`: nothing to restore. `pending`: someone has to approve it (Ask to Buy). */
export type PurchaseResult = 'done' | 'canceled' | 'pending' | 'taken' | 'none' | 'failed'

const Purchases = createContext<Shop | null>(null)

/** Core checks the purchase with Apple or Google and gives the plan; only then is it finished with the store. */
const confirmWithBackend = async (purchase: Purchase): Promise<PurchaseConfirmation> => {
  try {
    const { purchaseToken } = purchase
    if (STORE === 'google') await api.post('/billing/google', { purchaseToken }, { timeout: 45_000 })
    else await api.post('/billing/apple', { transaction: purchaseToken }, { timeout: 45_000 })
    return { status: 'entitled', alreadyGranted: false }
  } catch (error) {
    if (apiErrorCode(error) === `${STORE}_purchase_taken`) return { status: 'ownership_conflict', alreadyGranted: true }
    // Anything else may pass later: it stays unfinished, and is tried again the next time the app opens.
    throw error
  }
}

/**
 * The App Store or Google Play, open while someone is signed in who could buy the plan. It
 * also picks up purchases that didn't get through: the app closed halfway, no
 * connection, or a parent who approved it later.
 */
export function PurchasesProvider({ children }: { children: ReactNode }) {
  const { isSignedIn, userId } = useAuth()
  const [shop, setShop] = useState<Shop | null>(null)
  return (
    <Purchases value={shop}>
      {/* Beside the app, not around it: signing in or out mustn't rebuild every screen. */}
      {isSignedIn && STORE ? <OpenShop key={userId} onChange={setShop} /> : null}
      {children}
    </Purchases>
  )
}

function OpenShop({ onChange }: { onChange: (shop: Shop | null) => void }) {
  const queryClient = useQueryClient()
  const { data: billing } = useBilling()
  const productId = billing?.enabled && !billing.licensed ? storeProductId(billing) : null

  useEffect(() => {
    if (!productId) return
    let closed = false
    let close = () => {}
    const open = async () => {
      const store = await import('expo-iap')
      await store.initConnection()
      if (closed) return void store.endConnection()
      const flow = store.createPurchaseFlow({
        confirmWithBackend,
        confirmTimeoutMs: 60_000,
        isConsumable: () => false,
      })
      const unsubscribe = flow.subscribe(({ status }) => {
        if (status.status !== 'entitled') return
        // Known at once, even if the next read of it fails.
        queryClient.setQueryData<Billing>(BILLING_QUERY_KEY, (old) => old && { ...old, licensed: true })
        void queryClient.invalidateQueries({ queryKey: BILLING_QUERY_KEY })
      })
      // A code is redeemed in the Play Store itself: what it bought is there once they're back.
      const back =
        STORE === 'google' &&
        AppState.addEventListener('change', (state) => {
          if (state === 'active') void flow.recoverPurchases().catch(() => {})
        })
      close = () => {
        if (back) back.remove()
        unsubscribe()
        flow.dispose()
        void store.endConnection()
      }
      void flow.recoverPurchases().catch(() => {})
      const products = await store.fetchProducts({ skus: [productId], type: 'in-app' })
      const product = (products as Product[] | null)?.find((item) => item.id === productId)
      if (product && !closed) onChange({ store, flow, product })
    }
    // No store to talk to: the plan just can't be bought here now.
    open().catch((error) => console.warn('[purchases]', error))
    return () => {
      closed = true
      close()
      onChange(null)
    }
  }, [productId, queryClient, onChange])

  return null
}

const resultOf = (status: PurchaseFlowStatus): PurchaseResult => {
  if (status.status === 'entitled') return 'done'
  if (status.status === 'store_pending') return 'pending'
  return status.status === 'ownership_conflict' ? 'taken' : 'failed'
}

/** Buying the plan in the app. `canBuy` is false on the web, in Expo Go, and where the server or the store doesn't sell it. */
export function usePurchases() {
  const shop = use(Purchases)

  const restore = async (): Promise<PurchaseResult> => {
    if (!shop) return 'failed'
    try {
      await shop.store.restorePurchases()
      const results = (await shop.flow.recoverPurchases({ includeFinished: true })).map(({ status }) => resultOf(status))
      return results.find((result) => result === 'done') ?? results[0] ?? 'none'
    } catch (error) {
      return shop.store.isUserCancelledError(error) ? 'canceled' : 'failed'
    }
  }

  const buy = async (): Promise<PurchaseResult> => {
    if (!shop) return 'failed'
    const { store, flow, product } = shop
    try {
      const bought = await store.requestPurchase({
        request: { apple: { sku: product.id }, google: { skus: [product.id] } },
        type: 'in-app',
      })
      const purchase = Array.isArray(bought) ? bought[0] : bought
      return purchase ? resultOf(await flow.processPurchase(purchase)) : 'pending'
    } catch (error) {
      if (store.isUserCancelledError(error)) return 'canceled'
      const code = (error as { code?: string })?.code
      // Google Play won't sell it twice: this account has it, so it's restored.
      if (code === store.ErrorCode.AlreadyOwned) return restore()
      return code === store.ErrorCode.Pending || code === store.ErrorCode.DeferredPayment ? 'pending' : 'failed'
    }
  }

  /** Apple's own sheet for a code from App Store Connect (apps may not ask for one themselves), or Google Play's page for a promo code. */
  const redeem = async (): Promise<PurchaseResult> => {
    if (!shop) return 'failed'
    try {
      const purchase = await shop.store.openRedeemOfferCode()
      // None: they closed it, or the store delivers the purchase on its own, which the flow is listening for.
      return purchase ? resultOf(await shop.flow.processPurchase(purchase)) : 'canceled'
    } catch (error) {
      return shop.store.isUserCancelledError(error) ? 'canceled' : 'failed'
    }
  }

  return { canBuy: !!shop, product: shop?.product, buy, redeem, restore }
}
