import { useEffect, useRef } from 'react'
import { useBilling, useClaimTiun, useTiunAppearance } from '@/hooks/useBilling'
import { apiErrorMessage } from '@/lib/apiError'
import { desktop } from '@/lib/desktop'
import { initTiun, tiun } from '@/lib/tiun'
import { toast } from '@/lib/toast'

/**
 * Claims a Tiun purchase for this account while it has no plan: right after
 * checkout, or on a later visit by someone who paid and left before that
 * (Tiun keeps its session). Only where Tiun sells; elsewhere its script never
 * loads, nor in the desktop app, where checkout is in the browser. Renders nothing.
 */
export default function TiunLicenseSync() {
  const billing = useBilling()
  const config = !desktop && billing.data?.enabled && !billing.data.licensed ? billing.data.checkout : null
  const appearance = useTiunAppearance()
  const claim = useClaimTiun()
  const claimRef = useRef(claim.mutate)
  claimRef.current = claim.mutate
  // Tiun accounts already tried this page load: a failed claim isn't retried on every userChange.
  const tried = useRef(new Set<string>())

  const snippetId = config?.snippetId
  const productId = config?.productId
  const sandbox = config?.sandbox
  useEffect(() => {
    if (!snippetId || !productId) return
    // Listening first: the initial state arrives as userChange 'init'.
    const off = tiun.on('userChange', ({ event, user }) => {
      if (!user?.productAccess.includes(productId)) return
      if (event !== 'checkout' && tried.current.has(user.userId)) return
      tried.current.add(user.userId)
      claimRef.current(undefined, {
        onSuccess: () => toast.success('You’re on the Self-host plan', { description: 'Start your first task.' }),
        onError: (error) => toast.error("Couldn't add the Self-host plan", { description: apiErrorMessage(error) }),
      })
    })
    initTiun({ snippetId, productId, sandbox: !!sandbox }, appearance)
    return off
    // The theme follows in the effect below, without listening again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snippetId, productId, sandbox])

  useEffect(() => {
    if (snippetId) tiun.setAppearance(appearance)
  }, [snippetId, appearance])

  return null
}
