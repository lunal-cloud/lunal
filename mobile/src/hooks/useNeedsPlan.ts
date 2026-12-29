import { router } from 'expo-router'
import { useBilling } from '@/hooks/useBilling'
import { NATIVE_IOS } from '@/lib/appleAccount'
import { notify } from '@/lib/feedback'

/** What to do when an account without the plan starts something: the plan's sheet, where the App Store sells it. */
export const useNeedsPlan = () => {
  const billing = useBilling().data
  return () =>
    NATIVE_IOS && billing?.appleProductId
      ? router.push('/plan')
      : notify('Your account needs a plan', 'Starting tasks takes the Self-host plan, and this account doesn’t have it.')
}
