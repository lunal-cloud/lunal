import assert from 'node:assert/strict'
import { test } from 'vitest'
import { parsePricingLine } from '../src/services/tiun-service.ts'

test("reads Tiun's pricing line as cents and a currency", () => {
  assert.deepEqual(parsePricingLine('$\u202F4.99 once'), { amount: 499, currency: 'usd' })
  assert.deepEqual(parsePricingLine('$49 once'), { amount: 4900, currency: 'usd' })
  assert.deepEqual(parsePricingLine('€\u202F1,299.50 once'), { amount: 129950, currency: 'eur' })
  assert.deepEqual(parsePricingLine('CHF 240 /year'), { amount: 24000, currency: 'chf' })
})

test('no number, no price', () => {
  assert.equal(parsePricingLine('Free'), null)
})
