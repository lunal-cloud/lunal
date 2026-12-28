import { describe, expect, test } from 'vitest'
import { formatBytes as mobileFormatBytes } from '../../mobile/src/lib/formatBytes'
import { formatSize } from '../src/lib/format'
import { formatBytes as webFormatBytes } from '../src/lib/formatBytes'

describe.each([
  ['mobile attachments', mobileFormatBytes],
  ['web attachments', webFormatBytes],
])('%s', (_name, formatBytes) => {
  test.each([
    [-1, '-1 B'],
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1_048_063, '1023 KB'],
    [1_048_064, '1.0 MB'],
    [1_048_570, '1.0 MB'],
    [1_048_575, '1.0 MB'],
    [1_048_576, '1.0 MB'],
    [1_572_864, '1.5 MB'],
    [5_242_880, '5.0 MB'],
  ])('%i bytes => %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected)
  })
})

describe('web file sizes', () => {
  test.each([
    [-1, '-1 B'],
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1_048_524, '1023.9 KB'],
    [1_048_525, '1.0 MB'],
    [1_048_570, '1.0 MB'],
    [1_048_575, '1.0 MB'],
    [1_048_576, '1.0 MB'],
    [5_242_880, '5.0 MB'],
    [2_147_483_648, '2048.0 MB'],
  ])('%i bytes => %s', (bytes, expected) => {
    expect(formatSize(bytes)).toBe(expected)
  })
})
