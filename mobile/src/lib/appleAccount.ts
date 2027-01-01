import Constants, { ExecutionEnvironment } from 'expo-constants'
import { Platform } from 'react-native'

/** Our own iOS app, so Apple's sheets and the App Store are ours. Not in Expo Go, which is somebody else's. */
export const NATIVE_IOS = Platform.OS === 'ios' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient

/**
 * Asks for their Apple Account again, for a code the server ends Sign in with
 * Apple with. No code when Apple can't be asked (they may be signed out of it
 * on this phone): the account can still be deleted.
 */
export const confirmWithApple = async (): Promise<{ code?: string; canceled?: boolean }> => {
  if (!NATIVE_IOS) return {}
  try {
    const { signInAsync } = await import('expo-apple-authentication')
    return { code: (await signInAsync()).authorizationCode ?? undefined }
  } catch (error) {
    return { canceled: (error as { code?: string })?.code === 'ERR_REQUEST_CANCELED' }
  }
}
