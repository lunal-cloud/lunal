import { app, session } from 'electron'
import { frameCookie } from './addresses.ts'

/** Task previews: Lunal's, and a local core's while developing. Only these are looked at, so the API's traffic takes no detour. */
const PREVIEWS = ['https://*.preview.lunal.cloud/*', ...(app.isPackaged ? [] : ['http://localhost/*', 'http://*.preview.localhost/*'])]

/** Lets previews keep their cookies in the app's frames. Call once Electron is ready. */
export const allowPreviewCookies = () =>
  session.defaultSession.webRequest.onHeadersReceived({ urls: PREVIEWS }, ({ responseHeaders }, done) => {
    const name = Object.keys(responseHeaders ?? {}).find((header) => header.toLowerCase() === 'set-cookie')
    if (!name || !responseHeaders) return done({})
    done({ responseHeaders: { ...responseHeaders, [name]: responseHeaders[name]!.map(frameCookie) } })
  })
