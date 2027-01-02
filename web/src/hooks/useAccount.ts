import { useReverification, useUser } from '@clerk/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { GET_ME_QUERY_KEY, type MeUser } from '@/hooks/useMe'
import api from '@/lib/api'
import { squarePicture } from '@/lib/profilePicture'
import { toast } from '@/lib/toast'

/*
 * Changes to the account: its name, picture, email and password. They're
 * Clerk's, made from the browser; core keeps a copy of the profile, which is
 * read again after each change (a webhook does the same, a little later).
 */

/** Clerk wants to know it's them before a change: IdentityDialog asks, then calls one of these. */
export interface IdentityCheck {
  level: 'first_factor' | 'second_factor' | 'multi_factor'
  complete: () => void
  cancel: () => void
}

/** Runs a change, asking who they are first when Clerk wants that, then running it again. */
export type Verified = <T>(change: () => Promise<T>) => Promise<T>

export const useIdentityCheck = () => {
  const [check, setCheck] = useState<IdentityCheck | null>(null)
  const run = useReverification((change: () => Promise<unknown>) => change(), {
    onNeedsReverification: ({ level, complete, cancel }) => {
      const answered = (answer: () => void) => () => {
        setCheck(null)
        answer()
      }
      setCheck({ level: level ?? 'first_factor', complete: answered(complete), cancel: answered(cancel) })
    },
  })
  const verified: Verified = async <T>(change: () => Promise<T>) => {
    const result = await run(change)
    // Asked for again right after they answered: Clerk hands that back instead of throwing it.
    if (result && typeof result === 'object' && 'clerk_error' in result) throw new Error("Couldn't confirm it's you. Try again.")
    return result as T
  }
  return { check, verified }
}

/** Reads the profile again from Clerk, for core's copy and the page. */
const useSyncProfile = () => {
  const queryClient = useQueryClient()
  return async () => {
    const me = (await api.post('/auth/me/sync')).data.data as MeUser
    queryClient.setQueriesData({ queryKey: GET_ME_QUERY_KEY }, me)
  }
}

const useClerkUser = () => {
  const { user } = useUser()
  return () => {
    if (!user) throw new Error('Your account is still loading. Try again.')
    return user
  }
}

export const useSaveName = () => {
  const user = useClerkUser()
  const sync = useSyncProfile()
  return useMutation({
    mutationFn: async (name: { firstName: string; lastName: string }) => {
      await user().update(name)
      await sync()
    },
  })
}

/** A new picture, or null to take it away. */
export const useSavePicture = () => {
  const user = useClerkUser()
  const sync = useSyncProfile()
  return useMutation({
    mutationFn: async (file: File | null) => {
      await user().setProfileImage({ file: file && (await squarePicture(file)) })
      await sync()
    },
  })
}

/**
 * A new email, in place of the old one: `send` adds it and emails a code (or
 * is done at once, for one of theirs that's verified already) and gives back
 * its id, `verify` takes the code. `abandon` takes back one never verified.
 */
export const useChangeEmail = (verified: Verified) => {
  const user = useClerkUser()
  const sync = useSyncProfile()
  const find = (id: string) => user().emailAddresses.find((address) => address.id === id)

  const makePrimary = async (id: string) => {
    const old = user().primaryEmailAddress
    await verified(() => user().update({ primaryEmailAddressId: id }))
    // The old one would still sign them in. One that came with Google, Apple or GitHub stays: it belongs to that sign-in.
    if (old && old.id !== id && !old.linkedTo.length) await verified(() => old.destroy()).catch(() => {})
    await sync()
  }

  const send = useMutation({
    mutationFn: async (email: string) => {
      const same = (address: { emailAddress: string }) => address.emailAddress.toLowerCase() === email.toLowerCase()
      if (user().primaryEmailAddress && same(user().primaryEmailAddress!)) throw new Error("That's your email already.")
      const address = user().emailAddresses.find(same) ?? (await verified(() => user().createEmailAddress({ email })))
      if (address.verification.status === 'verified') {
        await makePrimary(address.id)
        return null
      }
      await address.prepareVerification({ strategy: 'email_code' })
      return address.id
    },
  })

  const verify = useMutation({
    mutationFn: async ({ id, code }: { id: string; code: string }) => {
      if (!find(id)) await user().reload()
      const address = find(id)
      if (!address) throw new Error('Send the code again.')
      // Verified already when only the last step failed before.
      if (address.verification.status !== 'verified') {
        const { verification } = await address.attemptVerification({ code })
        if (verification.status !== 'verified') throw new Error("That code didn't work. Try again.")
      }
      await makePrimary(id)
    },
  })

  const abandon = (id: string) => {
    const address = find(id)
    if (address && address.verification.status !== 'verified') void address.destroy().catch(() => {})
  }

  return { send, verify, abandon }
}

/** A new password, or a first one for someone who signs in with Google, Apple or GitHub. Signs out every other device, and the terminals. */
export const useSavePassword = (verified: Verified) => {
  const queryClient = useQueryClient()
  const user = useClerkUser()
  return useMutation({
    mutationFn: async (newPassword: string) => {
      await verified(() => user().updatePassword({ newPassword, signOutOfOtherSessions: true }))
      // Their sessions are core's, not Clerk's. The password is changed either way, so a failure here is its own.
      await api.delete('/cli/sessions').then(
        () => queryClient.invalidateQueries({ queryKey: ['cli-sessions'] }),
        () => toast.error("Couldn't sign out your terminals", { description: 'Sign them out below.' }),
      )
    },
  })
}
