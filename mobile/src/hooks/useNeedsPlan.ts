import { router } from 'expo-router'
import { useBilling } from '@/hooks/useBilling'
import { notify } from '@/lib/feedback'
import { storeProductId } from '@/lib/store'

/** What to do when an account without the plan starts something: the plan's sheet, where this app's store sells it. */
export const useNeedsPlan = () => {
  const billing = useBilling().data
  return () =>
    storeProductId(billing)
      ? router.push('/plan')
      : notify('Your account needs a plan', 'Starting tasks takes the Self-host plan, and this account doesn’t have it.')
}
