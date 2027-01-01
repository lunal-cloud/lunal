import type { Location } from 'react-router-dom'

/*
 * The website's "Buy lifetime" where Tiun sells: the API sends the buyer to
 * /settings/plan?buy=1, and that page opens checkout. It drops ?buy=1 so a
 * reload doesn't open it again, and leaves BUYING in its place, so a new
 * account isn't sent to onboarding from under the checkout.
 */
export const BUYING = { buying: true }

/** Arriving to buy: checkout hasn't been opened yet. */
export const isBuyLink = ({ pathname, search }: Pick<Location, 'pathname' | 'search'>) =>
  pathname === '/settings/plan' && new URLSearchParams(search).get('buy') === '1'

/** On the Plan page to buy, before or after checkout opened. */
export const isBuying = (location: Pick<Location, 'pathname' | 'search' | 'state'>) =>
  isBuyLink(location) || (location.pathname === '/settings/plan' && (location.state as { buying?: boolean } | null)?.buying === true)
