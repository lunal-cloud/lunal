import { expect, test } from 'vitest'
import { middleSquare } from '../src/lib/profilePicture.ts'

test('the middle square of a wide or tall picture, at most 512 pixels, never blown up', () => {
  expect(middleSquare(3000, 2000)).toEqual({ x: 500, y: 0, side: 2000, size: 512 })
  expect(middleSquare(600, 801)).toEqual({ x: 0, y: 101, side: 600, size: 512 })
  expect(middleSquare(100, 100)).toEqual({ x: 0, y: 0, side: 100, size: 100 })
})
