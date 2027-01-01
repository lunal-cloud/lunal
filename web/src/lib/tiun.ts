import { tiun } from '@tiun/sdk'

/** What the API gives to open Tiun's checkout (GET /billing → checkout). */
export interface TiunCheckout {
  /** Public: names the checkout snippet and its environment. */
  snippetId: string
  /** The Self-host license (p-live-… or p-test-…). */
  productId: string
  /** Tiun's sandbox (test payments): must match the snippet and product. */
  sandbox: boolean
}

export type TiunAppearance = 'light' | 'dark'

/**
 * Sets up Tiun's SDK for this server's checkout. init is idempotent (a second
 * call only merges its config), so anything that opens checkout can call it.
 * Never assign the SDK to window.tiun: Tiun's snippet uses that name.
 */
export const initTiun = (config: TiunCheckout, appearance: TiunAppearance) =>
  tiun.init({ snippetId: config.snippetId, sandbox: config.sandbox, language: 'en', appearance })

export { tiun }
