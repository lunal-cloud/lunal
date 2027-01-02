/*
 * localStorage can throw where it's blocked (private browsing, cookies off, a
 * full quota). Reading and writing go through here, so a page still works and
 * the setting just isn't remembered.
 */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
    } catch {
      // Blocked: the setting isn't remembered.
    }
  },
}
