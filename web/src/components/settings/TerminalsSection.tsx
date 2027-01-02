import { rowsClass, SettingRow, SettingsSection } from '@/components/settings/SettingsFrame'
import Button from '@/components/ui/Button'
import { useCliSessions, useEndCliSession } from '@/hooks/useCli'
import { apiErrorMessage } from '@/lib/apiError'
import { shortAge } from '@/lib/time'
import { toast } from '@/lib/toast'

const lastUsed = (at: string) => {
  const age = shortAge(at)
  return age === 'now' ? 'just now' : `${age} ago`
}

/** The terminals signed in with `lunal`, each with a way out. Nothing until there's one. */
export default function TerminalsSection() {
  const { data: sessions } = useCliSessions()
  const end = useEndCliSession()
  if (!sessions?.length) return null
  return (
    <SettingsSection title="Terminals">
      <div className={rowsClass}>
        {sessions.map((session) => (
          <SettingRow key={session.id} title={session.name} description={`Last used ${lastUsed(session.lastUsedAt)}`}>
            <Button
              size="sm"
              onClick={() =>
                end.mutate(session.id, {
                  onError: (error) => toast.error("Couldn't sign it out", { description: apiErrorMessage(error) }),
                })
              }
            >
              Sign out
            </Button>
          </SettingRow>
        ))}
      </div>
    </SettingsSection>
  )
}
