import { expect, test } from 'vitest'
import { BUYING, isBuying, isBuyLink } from '../src/lib/buyLink'

const at = (pathname: string, search = '', state: unknown = null) => ({ pathname, search, state })

test('the website’s buy link opens checkout once, and stays ahead of onboarding after', () => {
  expect(isBuyLink(at('/settings/plan', '?buy=1'))).toBe(true)
  expect(isBuying(at('/settings/plan', '?buy=1'))).toBe(true)
  // Checkout opened: the page dropped ?buy=1 and left its mark.
  expect(isBuyLink(at('/settings/plan', '', BUYING))).toBe(false)
  expect(isBuying(at('/settings/plan', '', BUYING))).toBe(true)
})

test('nothing else gets past onboarding', () => {
  expect(isBuying(at('/settings/plan'))).toBe(false)
  expect(isBuying(at('/settings', '?buy=1'))).toBe(false)
  expect(isBuying(at('/tasks/new', '', BUYING))).toBe(false)
})
