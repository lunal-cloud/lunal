import { Linking } from 'react-native'
import { notify } from '@/lib/feedback'

/** Where Lunal is, besides the app: web's onboarding has the same. */
export const REPO = 'lunal-cloud/lunal'
export const DISCORD = 'https://discord.gg/3jJSy3HWX9'
export const FOLLOW = [
  { place: 'x', name: 'X (Twitter)', url: 'https://x.com/uselunal' },
  { place: 'linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com/company/uselunal/' },
  { place: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/uselunal' },
  { place: 'facebook', name: 'Facebook', url: 'https://www.facebook.com/profile.php?id=61597937787655' },
] as const

/** Opens in the place's own app if it's there, else the browser. */
export const visit = (url: string) => void Linking.openURL(url).catch(() => notify("Couldn't open that", url))
