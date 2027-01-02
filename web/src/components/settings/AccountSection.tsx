import { useMutation } from '@tanstack/react-query'
import { rowsClass, SettingRow, SettingsSection } from '@/components/settings/SettingsFrame'
import Button from '@/components/ui/Button'
import { confirm } from '@/components/ui/ConfirmDialog'
import { useAuth } from '@/hooks/useAuth'
import { useGetMe } from '@/hooks/useMe'
import api from '@/lib/api'
import { apiErrorMessage } from '@/lib/apiError'
import { leaveSignedOut } from '@/lib/signOut'
import { toast } from '@/lib/toast'

/** The way to delete the account. */
export default function AccountSection() {
  const { data: me } = useGetMe()
  const { logout } = useAuth()
  // Its sandboxes are deleted on their providers first, which can take a while.
  const remove = useMutation({ mutationFn: () => api.delete('/auth/me', { timeout: 180_000 }) })

  const deleteAccount = async () => {
    const yes = await confirm({
      title: 'Delete your account?',
      description:
        'Your tasks, environments, keys, saved work and running sandboxes are deleted for good, along with your plan. This can’t be undone.',
      confirmLabel: 'Delete account',
    })
    if (!yes) return
    try {
      await remove.mutateAsync()
    } catch (error) {
      toast.error("Couldn't delete your account", { description: apiErrorMessage(error) })
      return
    }
    // Clerk may refuse to end a session whose user is gone: a fresh page has none.
    await logout().catch(leaveSignedOut)
  }

  return (
    <SettingsSection>
      <div className={rowsClass}>
        <SettingRow title="Delete account" description={me ? `${me.email}, with everything in it.` : 'With everything in it.'}>
          <Button size="sm" variant="destructive" loading={remove.isPending} onClick={() => void deleteAccount()}>
            Delete
          </Button>
        </SettingRow>
      </div>
    </SettingsSection>
  )
}
