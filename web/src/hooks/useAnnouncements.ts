import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import api from '@/lib/api'
import type { AnnouncementView } from '@/lib/announcements'

const viewsKey = (userId: string) => ['announcements', userId] as const

/** What this account did with the cards so far. Read again on coming back to the tab: one may have been closed elsewhere. */
export const useAnnouncementViews = (userId: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: viewsKey(userId ?? ''),
    enabled: enabled && !!userId,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => (await api.get('/announcements/state')).data.data as AnnouncementView[],
  })

/** Says what happened to a card. Shown here at once; if the server doesn't hear it, the card just comes back another day. */
export const useMarkAnnouncement = (userId: string | undefined) => {
  const queryClient = useQueryClient()
  return useCallback(
    (announcementId: string, event: 'seen' | 'clicked' | 'dismissed') => {
      const now = new Date().toISOString()
      queryClient.setQueryData<AnnouncementView[]>(viewsKey(userId ?? ''), (views = []) => {
        const before = views.find((view) => view.announcementId === announcementId)
        const view = before ?? { announcementId, views: 1, lastSeenAt: now, clickedAt: null, dismissedAt: null }
        const after =
          event === 'clicked'
            ? { ...view, clickedAt: now, lastSeenAt: now }
            : event === 'dismissed'
              ? { ...view, dismissedAt: now, lastSeenAt: now }
              : { ...view, views: (before?.views ?? 0) + 1, lastSeenAt: now }
        return [...views.filter((entry) => entry !== before), after]
      })
      void api.post(`/announcements/${announcementId}/${event}`).catch(() => {})
    },
    [queryClient, userId],
  )
}
