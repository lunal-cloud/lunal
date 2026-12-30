import Icon from '@/components/Icon'
import { showActions } from '@/components/Sheet'
import { useDisconnectGithub } from '@/hooks/useGithub'
import { apiErrorMessage } from '@/lib/api'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { useColors } from '@/lib/theme'

/** What's behind the connected account's ⋯: Disconnect, which asks first. */
export const useGithubMenu = () => {
  const c = useColors()
  const disconnect = useDisconnectGithub()
  const leave = async () => {
    const sure = await confirmDestructive(
      'Disconnect GitHub?',
      'Running sandboxes keep their clones, but agents can’t push or open pull requests until you reconnect.',
      'Disconnect',
    )
    if (!sure) return
    disconnect.mutate(undefined, {
      onError: (error) => {
        haptics.error()
        notify("Couldn't disconnect GitHub", apiErrorMessage(error))
      },
    })
  }
  return {
    pending: disconnect.isPending,
    open: () =>
      showActions('GitHub', [
        {
          label: 'Disconnect',
          destructive: true,
          icon: <Icon ios="link" md="link_off" color={c.danger} />,
          onPress: () => void leave(),
        },
      ]),
  }
}
