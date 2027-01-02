import type { TokenStorage } from '@clerk/electron'
import { safeStorage } from 'electron'
import { Store } from './store.ts'

const store = new Store<Record<string, string>>('session.json')
/** Decrypted once: Clerk asks for its token before every request. */
const known = new Map<string, string>()

/**
 * Clerk's session token, encrypted with a key from the system: the Mac's keychain, Windows' own
 * encryption, or Linux's keyring (GNOME's or KDE's). Never written in the clear: on a Linux without
 * a keyring it's only kept until Lunal quits.
 */
export const sessionToken: TokenStorage & { saved: () => Promise<void> } = {
  getItem(key) {
    const cached = known.get(key)
    if (cached !== undefined) return cached
    const sealed = store.get()[key]
    if (!sealed) return null
    try {
      const value = safeStorage.decryptString(Buffer.from(sealed, 'base64'))
      known.set(key, value)
      return value
    } catch {
      // The system's key changed or was refused: they sign in again.
      return null
    }
  },
  async setItem(key, value) {
    if (known.get(key) === value) return
    known.set(key, value)
    if (!safeStorage.isEncryptionAvailable()) return
    // Without a keyring, Chromium may offer a key anyone can look up.
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return
    let sealed: string
    try {
      sealed = safeStorage.encryptString(value).toString('base64')
    } catch {
      // The keychain or keyring was refused: signed in until Lunal quits.
      return
    }
    await store.set({ [key]: sealed })
  },
  async removeItem(key) {
    known.delete(key)
    await store.set({ [key]: '' })
  },
  saved: () => store.saved(),
}
