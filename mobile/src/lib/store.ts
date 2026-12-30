import Constants, { ExecutionEnvironment } from 'expo-constants'
import { Platform } from 'react-native'
import type { Billing } from '@/hooks/useBilling'
import { NATIVE_IOS } from '@/lib/appleAccount'

/** Our own Android app, so Google Play is ours. Not in Expo Go, which is somebody else's. */
const NATIVE_ANDROID = Platform.OS === 'android' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient

/** Who sells the plan in this app. Null in Expo Go and on the web. */
export const STORE = NATIVE_IOS ? 'apple' : NATIVE_ANDROID ? 'google' : null

/** What people know it as, starting a sentence, and the account they buy with there. */
export const STORE_NAME = STORE === 'google' ? 'Google Play' : 'The App Store'
export const STORE_ACCOUNT = STORE === 'google' ? 'Google Account' : 'Apple Account'

/** The plan in this app's store. Null when it can't be bought here. */
export const storeProductId = (billing: Billing | undefined) => (STORE && billing?.[`${STORE}ProductId`]) || null
