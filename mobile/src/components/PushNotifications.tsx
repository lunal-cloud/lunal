import {
  clearLastNotificationResponse,
  DEFAULT_ACTION_IDENTIFIER,
  setNotificationHandler,
  useLastNotificationResponse,
} from 'expo-notifications'
import { router } from 'expo-router'
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { openChat } from '@/lib/lastChat'
import { registerForPush } from '@/lib/push'

// Asked only while the app is on screen, where the thread itself shows it: nothing then.
setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false }),
})

/**
 * "Claude Code finished": keeps this phone registered while someone is signed
 * in, and opens the thread a tapped notification is about.
 */
export default function PushNotifications() {
  // On opening, and on coming back: they may have allowed notifications in the phone's settings meanwhile.
  useEffect(() => {
    void registerForPush()
    const subscription = AppState.addEventListener('change', (state) => state === 'active' && void registerForPush())
    return () => subscription.remove()
  }, [])

  const response = useLastNotificationResponse()
  useEffect(() => {
    if (response?.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER) return
    const { taskId, chatId } = response.notification.request.content.data ?? {}
    // Once: it would open again the next time this shows.
    clearLastNotificationResponse()
    if (typeof taskId !== 'string') return
    if (typeof chatId === 'string') openChat(taskId, chatId)
    // Threads are under any screen pushed over them.
    if (router.canDismiss()) router.dismissAll()
    router.navigate({ pathname: '/tasks/[id]', params: { id: taskId } })
  }, [response])

  return null
}
