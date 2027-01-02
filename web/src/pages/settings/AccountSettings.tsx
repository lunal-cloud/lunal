import { useUser } from '@clerk/react'
import { useRef, useState } from 'react'
import AccountSection from '@/components/settings/AccountSection'
import { rowsClass, SettingRow, SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import SignInSection from '@/components/settings/SignInSection'
import TerminalsSection from '@/components/settings/TerminalsSection'
import Avatar from '@/components/ui/Avatar'
import Button from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import SaveBar from '@/components/ui/SaveBar'
import { useSaveName, useSavePicture } from '@/hooks/useAccount'
import { useGetMe, type MeUser } from '@/hooks/useMe'
import { accountErrorMessage } from '@/lib/clerkError'
import { PICTURE_TYPES } from '@/lib/profilePicture'
import { toast } from '@/lib/toast'

/** Who they are: picture and name, how they sign in, and the way out. */
export default function AccountSettings() {
  const { data: me } = useGetMe()
  const saveName = useSaveName()
  const [draft, setDraft] = useState<{ firstName?: string; lastName?: string }>({})
  // The page is behind sign-in, so there's always someone.
  if (!me) return null

  const saved = { firstName: me.firstName ?? '', lastName: me.lastName ?? '' }
  const name = { ...saved, ...draft }
  const changed = name.firstName.trim() !== saved.firstName || name.lastName.trim() !== saved.lastName
  const save = () =>
    saveName.mutate(
      { firstName: name.firstName.trim(), lastName: name.lastName.trim() },
      {
        onSuccess: () => {
          setDraft({})
          toast.success('Name saved')
        },
        onError: (error) => toast.error("Couldn't save your name", { description: accountErrorMessage(error) }),
      },
    )

  return (
    <SettingsFrame
      title="Account"
      description="Your profile, and how you sign in."
      bar={<SaveBar open={changed} saving={saveName.isPending} onSave={save} onDiscard={() => setDraft({})} />}
    >
      <SettingsSection title="Profile">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (changed && !saveName.isPending) save()
          }}
        >
          <div className={rowsClass}>
            <PictureRow me={me} />
            {(['firstName', 'lastName'] as const).map((part) => {
              const label = part === 'firstName' ? 'First name' : 'Last name'
              return (
                <SettingRow key={part} title={<label htmlFor={part}>{label}</label>}>
                  <input
                    id={part}
                    maxLength={100}
                    autoComplete={part === 'firstName' ? 'given-name' : 'family-name'}
                    value={name[part]}
                    disabled={saveName.isPending}
                    onChange={(event) => setDraft((current) => ({ ...current, [part]: event.target.value }))}
                    className={fieldClass('sm', 'w-64 max-sm:w-full')}
                  />
                </SettingRow>
              )
            })}
          </div>
          {/* Enter in either field saves. */}
          <button type="submit" hidden />
        </form>
      </SettingsSection>
      <SignInSection me={me} />
      <TerminalsSection />
      <AccountSection />
    </SettingsFrame>
  )
}

/** The picture changes as soon as one is picked, without the page's Save. */
function PictureRow({ me }: { me: MeUser }) {
  const { user } = useUser()
  const picture = useSavePicture()
  const input = useRef<HTMLInputElement>(null)
  const change = (file: File | null) =>
    picture.mutate(file, {
      onSuccess: () => toast.success(file ? 'Picture changed' : 'Picture removed'),
      onError: (error) => toast.error("Couldn't change your picture", { description: accountErrorMessage(error) }),
    })
  const removing = picture.isPending && picture.variables === null

  return (
    <SettingRow title="Picture" description="PNG, JPEG, WebP or GIF. The middle is used.">
      <div className="flex items-center gap-2">
        {user?.hasImage && (
          <Button variant="ghost" size="sm" disabled={picture.isPending} loading={removing} onClick={() => change(null)}>
            Remove
          </Button>
        )}
        <Button size="sm" disabled={!user || removing} loading={picture.isPending && !removing} onClick={() => input.current?.click()}>
          {user?.hasImage ? 'Change' : 'Upload'}
        </Button>
        <Avatar src={me.imageUrl} name={me.firstName || me.email} className="ml-2 size-10 rounded-lg text-sm" />
        <input
          ref={input}
          type="file"
          hidden
          accept={PICTURE_TYPES.join(',')}
          aria-label="Picture"
          onChange={(event) => {
            const file = event.target.files?.[0]
            // So the same file can be picked again.
            event.target.value = ''
            if (file) change(file)
          }}
        />
      </div>
    </SettingRow>
  )
}
