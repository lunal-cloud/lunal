import { expect, test } from 'vitest'
import { headStart } from '../src/head-start.ts'

const version = Buffer.from('RFB 003.008\n')
const begin = () => {
  const answers: number[][] = []
  return { answers, ...headStart((data) => answers.push([...data])) }
}

test('answers what the desktop’s server asks first, and keeps the browser’s own answers from it', () => {
  const { answers, heard, passes } = begin()
  heard(version)
  heard(Uint8Array.from([1, 1]).buffer)
  expect(passes(version)).toBe(false)
  heard(Uint8Array.from([0, 0, 0, 0]))
  expect(answers).toEqual([[...version], [1], [1]])
  // About the screen: from here on it's between the two of them.
  heard(Uint8Array.from([5, 0, 3, 32]))
  expect(passes(Uint8Array.from([1]))).toBe(false)
  expect(passes(Uint8Array.from([1]).buffer)).toBe(false)
  expect(passes(Uint8Array.from([1]))).toBe(true)
  heard(version)
  expect(answers).toHaveLength(3)
})

test('stays out of it with a server that asks something else', () => {
  const { answers, heard, passes } = begin()
  heard(version)
  heard(Uint8Array.from([1, 2]))
  heard(Uint8Array.from([0, 0, 0, 0]))
  expect(answers).toEqual([[...version]])
  expect(passes(version)).toBe(false)
  expect(passes(Uint8Array.from([2]))).toBe(true)

  const windows = begin()
  windows.heard(Uint8Array.from([2, 1, 66]))
  windows.heard(version)
  expect(windows.answers).toEqual([])
  expect(windows.passes(version)).toBe(true)
})
