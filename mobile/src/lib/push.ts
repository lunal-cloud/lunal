import Constants, { ExecutionEnvironment } from 'expo-constants'
import { Platform } from 'react-native'
import { api } from '@/lib/api'

/** The app's project at Expo, whose push service sends our notifications. `eas init` puts it in app.json. */
const PROJECT_ID: string | undefined = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId

/** Our own app on a phone: Expo Go and the web build have no notifications of ours. */
export const PUSH = Platform.OS !== 'web' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient && !!PROJECT_ID

/** The server knows this phone, for whoever is signed in. */
let registered = false

/** Nobody has said yes or no to notifications on this phone yet, so asking still can. */
export const canAskForPush = async () => {
  if (!PUSH) return false
  try {
    const push = await import('expo-notifications')
    return (await push.getPermissionsAsync()).status === push.PermissionStatus.UNDETERMINED
  } catch {
    return false
  }
}

/**
 * Has the server tell this phone when an agent finishes, if notifications are
 * allowed. `ask` shows the system's question, which it does only once ever.
 */
export const registerForPush = async (ask = false) => {
  if (!PUSH || registered) return
  try {
    const push = await import('expo-notifications')
    // Android asks only once there's a channel to ask for.
    if (Platform.OS === 'android')
      await push.setNotificationChannelAsync('default', { name: 'Agents', importance: push.AndroidImportance.HIGH })
    let { granted, status } = await push.getPermissionsAsync()
    if (!granted && ask && status === push.PermissionStatus.UNDETERMINED)
      ({ granted } = await push.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } }))
    if (!granted) return
    const { data: token } = await push.getExpoPushTokenAsync({ projectId: PROJECT_ID })
    await api.put('/settings/push-device', { token })
    registered = true
  } catch (error) {
    // No connection, say: the next time the app opens tries again.
    console.warn('[push]', error)
  }
}

/** Signed out: this phone isn't told about that account anymore, and what it was told goes. */
export const leavePush = async () => {
  registered = false
  if (!PUSH) return
  try {
    const push = await import('expo-notifications')
    await Promise.all([push.unregisterForNotificationsAsync(), push.dismissAllNotificationsAsync()])
  } catch (error) {
    console.warn('[push]', error)
  }
}
