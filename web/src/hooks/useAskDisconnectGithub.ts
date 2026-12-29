import { confirm } from '@/components/ui/ConfirmDialog'
import { useDisconnectGithub } from '@/hooks/useGithub'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

/** Disconnects GitHub, once you've said yes. */
export const useAskDisconnectGithub = () => {
  const disconnect = useDisconnectGithub()
  return {
    pending: disconnect.isPending,
    ask: async () => {
      const ok = await confirm({
        title: 'Disconnect GitHub?',
        description: 'Running sandboxes keep their clones, but agents can’t push or open pull requests until you reconnect.',
        confirmLabel: 'Disconnect',
      })
      if (!ok) return
      try {
        await disconnect.mutateAsync()
        toast.success('GitHub disconnected')
      } catch (error) {
        toast.error("Couldn't disconnect GitHub", { description: apiErrorMessage(error) })
      }
    },
  }
}
