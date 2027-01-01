import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectSlackContext, type SlackTaskAuthorization } from '../src/services/slack-task-context.js'
import { importSlackFiles } from '../src/services/slack-task-files.js'
import type { SlackTaskInput } from '../src/lib/slack-task-input.js'

vi.mock('../src/services/slack-auth-service.js', () => ({
  authorizeSlackAction: vi.fn(async () => ({ allowed: true })),
}))
vi.mock('../src/services/slack-task-routing.js', () => ({
  withSlackTaskToken: (connection: { token: string }, operation: (token: string) => unknown) => operation(connection.token),
}))

const input: SlackTaskInput = {
  teamId: 'TTEST',
  userId: 'UREQUESTER',
  channelId: 'CTEST',
  source: 'shortcut',
  sourceTs: '1700000000.000020',
  rootTs: '1700000000.000001',
  text: 'Selected',
  isDm: false,
}
const authorization = {
  installation: { grantedScopes: [] },
  channel: { historyVisibility: 'public' },
  token: 'fixture',
  versions: {},
} as unknown as SlackTaskAuthorization
const stamp = (index: number) => `1700000000.${String(index).padStart(6, '0')}`
const page = (messages: unknown[], has_more = false) => Response.json({ ok: true, messages, has_more })

afterEach(() => vi.unstubAllGlobals())

describe('collectSlackContext', () => {
  it('preserves selection text and speaker even if the root exceeds the budget', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        page([
          { ts: input.rootTs, text: 'x'.repeat(15_000), user: 'UAUTHOR' },
          { ts: input.sourceTs, thread_ts: input.rootTs, text: 'Selected <@UAUTHOR|CEO Jane>', user: 'USECOND' },
        ]),
      ),
    )
    const preview = await collectSlackContext(input, authorization)
    const [root, selected] = preview.context.messages
    expect(root?.speaker).toMatch(/^Slack member/)
    expect(selected?.text).toEqual(`Selected @${root?.speaker}`)
    expect(selected?.speaker).not.toEqual(root?.speaker)
    expect(preview.context.messages.reduce((length, quote) => length + quote.text.length, 0)).toBeLessThanOrEqual(12_000)
  })

  it('uses the final reply when Slack includes the parent plus 15 replies', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        page(
          [
            { ts: input.rootTs, text: 'root' },
            ...Array.from({ length: 15 }, (_, i) => ({ ts: stamp(i + 6), thread_ts: input.rootTs, text: `reply ${i}` })),
          ],
          true,
        ),
      ),
    )
    const preview = await collectSlackContext(input, authorization)
    expect(preview.context.messages.at(-1)?.text).toBe('reply 14')
    expect(preview.omissions).toContain('Some replies were outside Lunal’s thread import limit.')
  })

  it('checks a missing selected reply on a partial page without claiming the missing root was deleted', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page([{ ts: stamp(5), thread_ts: input.rootTs, text: 'another reply' }], true))
      .mockResolvedValueOnce(page([]))
    vi.stubGlobal('fetch', fetch)
    const preview = await collectSlackContext(input, authorization)
    expect(String(fetch.mock.calls[1]?.[0])).toContain(`oldest=${input.sourceTs}`)
    expect(preview.context.messages.some(({ ts }) => ts === input.sourceTs)).toBe(false)
    expect(preview.omissions).toContain('Slack did not return the root message in the available thread page.')
    expect(preview.omissions.some((text) => text.includes('initiating Slack message was deleted'))).toBe(true)
  })

  it('honors explicit deletions even on a partial page', async () => {
    const fetch = vi.fn(async () => page([{ ts: stamp(30), deleted_ts: input.sourceTs, subtype: 'message_deleted' }], true))
    vi.stubGlobal('fetch', fetch)
    const preview = await collectSlackContext(input, authorization)
    expect(fetch).toHaveBeenCalledOnce()
    expect(preview.context.messages).toEqual([])
  })
})

describe('importSlackFiles', () => {
  const files = [
    { id: 'FTEST1', name: 'first.txt' },
    { id: 'FTEST2', name: 'second.txt' },
  ]
  const hosted = (id: string) =>
    Response.json({
      ok: true,
      file: {
        id,
        name: 'snippet.txt',
        mode: 'snippet',
        size: 4,
        channels: [input.channelId],
        url_private: 'https://files.slack.com/files-pri/test',
      },
    })

  it('continues after a transient error and safely imports the next Slack snippet', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('upstream unavailable', { status: 503 }))
      .mockResolvedValueOnce(hosted(files[1]!.id))
      .mockResolvedValueOnce(new Response('text'))
    vi.stubGlobal('fetch', fetch)
    const result = await importSlackFiles(input, authorization, files)
    expect(result.retryAt).toBe(0)
    expect(result.included).toEqual([files[1]])
    expect(result.attachments[0]?.base64).toBe('dGV4dA==')
    expect(result.omissions).not.toContain('Remaining selected files were skipped after Slack limited requests.')
  })

  it('stops on an actual 429 and uses the fallback interval for an empty Retry-After', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(hosted(files[0]!.id))
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '' } }))
    vi.stubGlobal('fetch', fetch)
    const result = await importSlackFiles(input, authorization, files)
    expect(result.retryAt).toBeGreaterThan(Date.now() + 50_000)
    expect(result.omissions).toContain('Remaining selected files were skipped after Slack limited requests.')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
