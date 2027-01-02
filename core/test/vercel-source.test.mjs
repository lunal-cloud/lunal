import assert from 'node:assert/strict'
import test from 'node:test'
import { vercelSource } from '../src/sandbox/providers/vercel-source.ts'

const image = 'ghcr.io/rinkitadhana/lunal/sandbox'
const digest = '@sha256:' + 'a'.repeat(64)
for (const template of [undefined, '', image, image + ':latest', image + digest, image + ':beta' + digest, ' ' + image + ':v2 ']) {
  test(`Vercel uses node24 for ${template}`, () => {
    assert.deepEqual(vercelSource(template), { params: { image: 'vercel/sandbox/node:24' }, template: 'node24' })
  })
}
test('saved runtimes map to images; custom images and snapshots retain their source', () => {
  assert.deepEqual(vercelSource('python3.13'), { params: { image: 'vercel/sandbox/python:3.14' }, template: 'python3.13' })
  const custom = image + '-custom:latest'
  assert.deepEqual(vercelSource(custom), { params: { image: custom }, template: custom })
  assert.deepEqual(vercelSource(image, 'snap'), {
    params: { source: { type: 'snapshot', snapshotId: 'snap' } },
    template: undefined,
  })
})
