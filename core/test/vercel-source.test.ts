import { describe, expect, test } from 'vitest'
import { VERCEL_REGIONS, vercelRegion, vercelSource } from '../src/sandbox/providers/vercel-source.ts'

const image = 'ghcr.io/rinkitadhana/lunal/sandbox'
const digest = '@sha256:' + 'a'.repeat(64)

describe('vercelSource', () => {
  test.each([undefined, '', image, image + ':latest', image + digest, image + ':beta' + digest, ' ' + image + ':v2 '])(
    'uses node24 for %j',
    (template) => {
      expect(vercelSource(template)).toEqual({ params: { image: 'vercel/sandbox/node:24' }, template: 'node24' })
    },
  )

  test('maps saved runtimes to images, and keeps custom images and snapshots', () => {
    expect(vercelSource('node22')).toEqual({ params: { image: 'vercel/sandbox/node:22' }, template: 'node22' })
    expect(vercelSource('python3.13')).toEqual({ params: { image: 'vercel/sandbox/python:3.14' }, template: 'python3.13' })
    const custom = image + '-custom:latest'
    expect(vercelSource(custom)).toEqual({ params: { image: custom }, template: custom })
    expect(vercelSource(image, 'snap')).toEqual({
      params: { source: { type: 'snapshot', snapshotId: 'snap' } },
      template: undefined,
    })
  })
})

test('a sandbox starts in the region picked, or where its snapshot is', () => {
  expect(VERCEL_REGIONS[0]!.value).toBe('iad1')
  expect(vercelRegion(undefined)).toBeUndefined()
  expect(vercelRegion('fra1')).toBe('fra1')
  expect(vercelRegion('fra1', ['iad1', 'fra1'])).toBe('fra1')
  expect(vercelRegion('fra1', ['iad1'])).toBe('iad1')
  expect(vercelRegion(undefined, ['bom1'])).toBe('bom1')
})
