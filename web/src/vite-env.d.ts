/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string
  readonly VITE_CLERK_PROXY_URL?: string
  readonly VITE_POSTHOG_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** The release version (web/package.json), and an id unique to this build. */
declare const __APP_VERSION__: string
declare const __APP_BUILD__: string
