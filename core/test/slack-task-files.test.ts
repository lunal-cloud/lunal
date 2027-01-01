import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadSlackFile } from '../src/services/slack-task-files.js'
import { MAX_ATTACHMENT_BYTES, taskAttachments } from '../src/lib/task-attachments.js'

afterEach(() => vi.unstubAllGlobals())

describe('Slack file downloads', () => {
  it('sends the token only to Slack’s private file endpoint and refuses redirects', async () => {
    const fetch = vi.fn(async () => new Response('proof'))
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    await expect(
      downloadSlackFile('fixture', new URL('https://files.slack.com.example.test/files-pri/file'), 5, signal),
    ).rejects.toMatchObject({ code: 'file_not_allowed' })
    expect(fetch).not.toHaveBeenCalled()

    const url = new URL('https://files.slack.com/files-pri/file')
    await expect(downloadSlackFile('fixture', url, 5, signal)).resolves.toEqual(Buffer.from('proof'))
    expect(fetch).toHaveBeenCalledWith(url, { headers: { Authorization: 'Bearer fixture' }, redirect: 'error', signal })
  })

  it('stops an over-limit response even when the byte length is unknown', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(6))
      },
      cancel,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(stream)),
    )
    await expect(
      downloadSlackFile('fixture', new URL('https://files.slack.com/files-pri/file'), 5, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'file_too_large' })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('accepts the exact decoded limits and rejects malformed content types', () => {
    const base64 = Buffer.alloc(MAX_ATTACHMENT_BYTES).toString('base64')
    const file = { name: 'test', mime: 'text/plain', base64 }
    expect(taskAttachments.safeParse([file, file]).success).toBe(true)
    expect(taskAttachments.safeParse([{ ...file, mime: 'text/plain\r\nunexpected' }]).success).toBe(false)
    expect(taskAttachments.safeParse([file, file, { ...file, base64: 'AA==' }]).success).toBe(false)
  })
})
