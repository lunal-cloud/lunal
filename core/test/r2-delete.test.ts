import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { deleteObjects, deletePrefix } from '../src/lib/r2.js'

vi.mock('../src/config/env.js', () => ({
  env: { R2_ACCOUNT_ID: 'test', R2_BUCKET: 'bucket', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test' },
}))

afterEach(() => vi.unstubAllGlobals())

const page = (keys: string[], more = false, token = '') =>
  new Response(
    '<ListBucketResult><IsTruncated>' +
      more +
      '</IsTruncated>' +
      keys.map((key) => '<Contents><Key>' + key + '</Key></Contents>').join('') +
      (token ? '<NextContinuationToken>' + token + '</NextContinuationToken>' : '') +
      '</ListBucketResult>',
  )

test('lists the whole prefix before deleting in signed batches and preserves the exact keys', async () => {
  const batches: string[] = []
  const requests: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    requests.push(request.method)
    if (request.method === 'GET') {
      expect(url.searchParams.get('prefix')).toBe('task/')
      if (requests.length === 1)
        return page(
          Array.from({ length: 1000 }, (_, i) => 'task/' + i),
          true,
          'a&amp;b+',
        )
      expect(url.searchParams.get('continuation-token')).toBe('a&b+')
      return page(['task/it&#39;s &amp; &lt;x&gt;&quot;&#13;&#10;'])
    }
    expect(url.searchParams.has('delete')).toBe(true)
    const body = await request.text()
    expect(request.headers.get('Content-MD5')).toBe(createHash('md5').update(body).digest('base64'))
    batches.push(body)
    return new Response('<DeleteResult/>')
  })
  await deletePrefix('task/')
  expect(requests).toEqual(['GET', 'GET', 'POST', 'POST'])
  expect(batches.map((body) => body.match(/<Object>/g)?.length)).toEqual([1000, 1])
  expect(batches[1]).toContain('<Key>task/it&apos;s &amp; &lt;x&gt;&quot;&#13;&#10;</Key>')
})

test.each([
  ['missing continuation token', () => page(['task/one'], true)],
  ['key outside the prefix', () => page(['other/one'])],
  ['incomplete listing', () => new Response('<ListBucketResult><Key>task/one</Key>')],
  ['a missing key', () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>1</KeyCount></ListBucketResult>')],
] as const)('stops before deleting on %s', async (_, response) => {
  const fetch = vi.fn().mockImplementationOnce(response).mockResolvedValueOnce(new Response('<DeleteResult/>'))
  vi.stubGlobal('fetch', fetch)
  await expect(deletePrefix('task/')).rejects.toThrow()
  expect(fetch).toHaveBeenCalledOnce()
})

test('a repeated continuation token never starts a delete', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(page(['task/one'], true, 'next'))
    .mockResolvedValueOnce(page(['task/two'], true, 'next'))
  vi.stubGlobal('fetch', fetch)
  await expect(deletePrefix('task/')).rejects.toThrow('continuation token')
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('reports failed keys and codes after trying every batch, including when R2 returns HTTP 200', async () => {
  const keys = Array.from({ length: 2001 }, (_, i) => 'task/' + i)
  keys[9] = 'task/a&b'
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        '<DeleteResult><Error><Code>AccessDenied</Code><Key>task/a&amp;b</Key></Error><Error><Key>task/42</Key><Code>InternalError</Code></Error></DeleteResult>',
      ),
    )
    .mockResolvedValueOnce(
      new Response('<DeleteResult><Error xmlns="urn:s3"><Key>task/1001</Key><Code>AccessDenied</Code></Error></DeleteResult>'),
    )
    .mockResolvedValueOnce(new Response('<DeleteResult/>'))
  vi.stubGlobal('fetch', fetch)
  await expect(deleteObjects(keys)).rejects.toThrow(/task\/a&b.*AccessDenied.*task\/42.*InternalError.*task\/1001.*AccessDenied/)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(await fetch.mock.calls[2]![0].text()).toContain('<Key>task/2000</Key>')
})

test.each([
  ['partial error without key', () => new Response('<DeleteResult><Error><Code>AccessDenied</Code></Error></DeleteResult>')],
  ['empty error', () => new Response('<DeleteResult><Error/></DeleteResult>')],
  ['incomplete XML', () => new Response('<DeleteResult>')],
  ['HTTP error', () => new Response('Bad request', { status: 400 })],
  ['transport error', () => Promise.reject(new Error('disconnected'))],
] as const)('tries the next batch after %s and rejects at the end', async (_, response) => {
  const fetch = vi.fn().mockImplementationOnce(response).mockResolvedValueOnce(new Response('<DeleteResult/>'))
  vi.stubGlobal('fetch', fetch)
  await expect(deleteObjects(Array.from({ length: 1001 }, (_, i) => String(i)))).rejects.toThrow(/R2/)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('an empty list sends no delete request', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await deleteObjects([])
  expect(fetch).not.toHaveBeenCalled()
})

test('an empty deletion prefix never lists the bucket', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(page([]))
  vi.stubGlobal('fetch', fetch)
  await expect(deletePrefix('')).rejects.toThrow(/empty prefix/i)
  expect(fetch).not.toHaveBeenCalled()
})

test('an error without a key never names the next successfully deleted object', async () => {
  const body = '<DeleteResult><Error><Code>Denied</Code></Error><Deleted><Key>task/ok</Key></Deleted></DeleteResult>'
  vi.stubGlobal('fetch', async () => new Response(body))
  await expect(deleteObjects(['task/ok'])).rejects.toMatchObject({ errors: ['unknown key (Denied)'] })
})

test('a rejected batch includes the R2 status, code and message without dumping the response', async () => {
  const body = '<s3:Error><s3:Code>InvalidRequest</s3:Code><s3:Message>Check a &amp; b</s3:Message><RequestId>id</RequestId></s3:Error>'
  vi.stubGlobal('fetch', async () => new Response(body, { status: 400 }))
  await expect(deleteObjects(['task/key'])).rejects.toMatchObject({
    errors: ['batch starting at "task/key" (HTTP 400 InvalidRequest "Check a & b")'],
  })
})

test('keeps the HTTP status if the error body is unreadable', async () => {
  const response = new Response(null, { status: 403 })
  vi.spyOn(response, 'text').mockRejectedValueOnce(new Error('connection closed'))
  vi.stubGlobal('fetch', async () => response)
  await expect(deleteObjects(['task/key'])).rejects.toThrow('HTTP 403')
})

test('decodes namespaced errors and keeps the full list when the summary is shortened', async () => {
  const keys = Array.from({ length: 8 }, (_, i) => 'task/key-' + i)
  const errors = keys.map((key) => `<s3:Error><s3:Key>${key}</s3:Key><s3:Code>Denied</s3:Code></s3:Error>`).join('')
  vi.stubGlobal('fetch', async () => new Response(`<s3:DeleteResult xmlns:s3="urn:s3">${errors}</s3:DeleteResult>`))
  await expect(deleteObjects(keys)).rejects.toMatchObject({
    errors: keys.map((key) => expect.stringContaining(key)),
    message: expect.not.stringContaining('key-7'),
  })
})
