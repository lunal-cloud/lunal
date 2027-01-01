import { getSlackConfig, normalizeSlackScopes, SLACK_OPTIONAL_BOT_SCOPES, SLACK_REQUIRED_BOT_SCOPES } from './slack.js'

/**
 * Minimal Slack OAuth and Web API client on plain fetch, matching lib/github.ts.
 * Never logs tokens, client secrets, or raw provider payloads.
 */

const SLACK_API_BASE = 'https://slack.com/api'
const SLACK_AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize'
const TIMEOUT_MS = 15_000

const REVOKED_TOKEN_CODES = new Set(['token_revoked', 'account_inactive', 'invalid_auth', 'not_authed'])
const OPTIONAL_SCOPE_SET = new Set<string>(SLACK_OPTIONAL_BOT_SCOPES)

export class SlackError extends Error {
  readonly isRevokedToken: boolean

  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
    readonly retryAfterSec?: number,
  ) {
    super(message ?? `Slack API error: ${code}`)
    this.name = 'SlackError'
    this.isRevokedToken = REVOKED_TOKEN_CODES.has(code)
  }
}

export interface SlackOAuthAccessResult {
  accessToken: string
  tokenType: string
  scope: string
  grantedScopes: string[]
  botUserId: string | null
  appId: string | null
  team: { id: string; name: string | null } | null
  enterprise: { id: string; name: string | null } | null
  isEnterpriseInstall: boolean
}

export interface SlackAuthTestResult {
  teamId: string
  team: string | null
  userId: string
  botId: string | null
  enterpriseId: string | null
}

export interface SlackChannelInfo {
  id: string
  name: string | null
  isPrivate: boolean
  isArchived: boolean
  isMember: boolean
  isShared: boolean
  isExtShared: boolean
  isOrgShared: boolean
  isChannel: boolean
  isGroup: boolean
  isIm?: boolean
  dmUserId?: string
  historyVisibility?: 'private' | 'public'
}

export const parseRetryAfter = (header: string | null): number | undefined => {
  if (!header) return undefined
  const seconds = header?.trim() ? Number(header) : NaN
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
}

const extractSlackErrorCode = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') return null
  const err = (payload as { error?: unknown }).error
  return typeof err === 'string' && err.length > 0 ? err : null
}

/**
 * Builds the Slack OAuth v2 authorization URL for installing or reauthorizing
 * the bot in a workspace. Only recognized optional scopes may be added.
 */
export const slackAuthorizeUrl = (state: string, extraScopes: readonly string[] = []): string => {
  const { clientId, redirectUrl } = getSlackConfig()
  const allowedExtras = extraScopes.filter((scope) => OPTIONAL_SCOPE_SET.has(scope))
  const scopes = normalizeSlackScopes([...SLACK_REQUIRED_BOT_SCOPES, ...allowedExtras]).join(',')
  const params = new URLSearchParams({
    client_id: clientId,
    scope: scopes,
    redirect_uri: redirectUrl,
    state,
  })
  return `${SLACK_AUTHORIZE_URL}?${params}`
}

/**
 * Exchanges a single-use Slack OAuth authorization code for a bot token.
 * Rejects malformed or non-bot responses cleanly.
 */
export const exchangeSlackOAuthCode = async (code: string): Promise<SlackOAuthAccessResult> => {
  const { clientId, clientSecret, redirectUrl } = getSlackConfig()
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUrl,
  })

  const response = await fetch(`${SLACK_API_BASE}/oauth.v2.access`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean
    error?: string
    access_token?: string
    token_type?: string
    scope?: string
    bot_user_id?: string
    app_id?: string
    is_enterprise_install?: boolean
    team?: { id?: string; name?: string } | null
    enterprise?: { id?: string; name?: string } | null
  } | null

  if (!response.ok || !payload?.ok) {
    const codeStr = extractSlackErrorCode(payload) ?? `http_${response.status}`
    throw new SlackError(
      codeStr,
      response.ok ? 401 : response.status,
      `Slack OAuth exchange failed (${codeStr}).`,
      parseRetryAfter(response.headers.get('retry-after')),
    )
  }

  const scope = typeof payload.scope === 'string' ? payload.scope : ''
  return {
    accessToken: typeof payload.access_token === 'string' ? payload.access_token : '',
    tokenType: typeof payload.token_type === 'string' ? payload.token_type : '',
    scope,
    grantedScopes: normalizeSlackScopes(scope),
    botUserId: typeof payload.bot_user_id === 'string' && payload.bot_user_id ? payload.bot_user_id : null,
    appId: typeof payload.app_id === 'string' && payload.app_id ? payload.app_id : null,
    team: payload.team?.id ? { id: payload.team.id, name: typeof payload.team.name === 'string' ? payload.team.name : null } : null,
    enterprise: payload.enterprise?.id
      ? { id: payload.enterprise.id, name: typeof payload.enterprise.name === 'string' ? payload.enterprise.name : null }
      : null,
    isEnterpriseInstall: payload.is_enterprise_install === true,
  }
}

/** Makes an authenticated Slack Web API call with timeout and typed errors. */
export const slackApiRequest = async <T>(
  method: string,
  token: string,
  options: {
    timeoutMs?: number
    httpMethod?: 'GET' | 'POST'
    params?: Record<string, string | undefined>
    body?: Record<string, unknown>
  } = {},
): Promise<T> => {
  const httpMethod = options.httpMethod ?? (options.body ? 'POST' : 'GET')
  const url = new URL(`${SLACK_API_BASE}/${method}`)
  if (options.params) {
    for (const [key, value] of Object.entries(options.params)) {
      if (value !== undefined) url.searchParams.set(key, value)
    }
  }

  const response = await fetch(url, {
    method: httpMethod,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body !== undefined && { 'Content-Type': 'application/json; charset=utf-8' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
  })

  const payload = (await response.json().catch(() => null)) as ({ ok?: boolean; error?: string } & T) | null

  if (!response.ok || !payload?.ok) {
    const codeStr = extractSlackErrorCode(payload) ?? `http_${response.status}`
    throw new SlackError(
      codeStr,
      response.status === 429 || codeStr === 'ratelimited' ? 429 : response.ok ? (payload?.error ? 400 : 502) : response.status,
      `Slack API ${method} failed (${codeStr}).`,
      parseRetryAfter(response.headers.get('retry-after')),
    )
  }

  return payload
}

export const slackAuthTest = async (token: string, timeoutMs?: number): Promise<SlackAuthTestResult> => {
  const data = await slackApiRequest<{
    team_id: string
    team?: string
    user_id: string
    bot_id?: string
    enterprise_id?: string
  }>('auth.test', token, { httpMethod: 'POST', timeoutMs })
  return {
    teamId: data.team_id,
    team: data.team ?? null,
    userId: data.user_id,
    botId: data.bot_id ?? null,
    enterpriseId: data.enterprise_id ?? null,
  }
}

export const slackAuthRevoke = async (token: string): Promise<{ revoked: boolean }> => {
  const data = await slackApiRequest<{ revoked?: boolean }>('auth.revoke', token, { httpMethod: 'POST' })
  return { revoked: data.revoked === true }
}

interface RawSlackChannel {
  id: string
  name?: string
  is_private?: boolean
  is_archived?: boolean
  is_member?: boolean
  is_shared?: boolean
  is_ext_shared?: boolean
  is_org_shared?: boolean
  is_channel?: boolean
  is_group?: boolean
  is_im?: boolean
  user?: string
}

const mapSlackChannel = (raw: RawSlackChannel): SlackChannelInfo => ({
  id: raw.id,
  name: typeof raw.name === 'string' ? raw.name : null,
  isPrivate: raw.is_private === true,
  isArchived: raw.is_archived === true,
  isMember: raw.is_member === true,
  isShared: raw.is_shared === true,
  isExtShared: raw.is_ext_shared === true,
  isOrgShared: raw.is_org_shared === true,
  isChannel: raw.is_channel === true,
  isGroup: raw.is_group === true,
  ...(raw.is_im && { isIm: true, dmUserId: raw.user }),
  ...(raw.is_private === true || raw.is_group === true
    ? { historyVisibility: 'private' as const }
    : raw.is_channel && raw.is_private === false && { historyVisibility: 'public' as const }),
})

export const slackConversationsInfo = async (token: string, channelId: string): Promise<SlackChannelInfo> => {
  const data = await slackApiRequest<{ channel: RawSlackChannel }>('conversations.info', token, {
    params: { channel: channelId },
  })
  return mapSlackChannel(data.channel)
}

export const slackConversationsList = async (
  token: string,
  options: { types?: string; excludeArchived?: boolean; maxPages?: number } = {},
): Promise<SlackChannelInfo[]> => {
  const types = options.types ?? 'public_channel,private_channel'
  const excludeArchived = options.excludeArchived ?? true
  const maxPages = options.maxPages ?? 5
  const channels: SlackChannelInfo[] = []
  let cursor: string | undefined

  for (let page = 0; page < maxPages; page++) {
    const data = await slackApiRequest<{
      channels?: RawSlackChannel[]
      response_metadata?: { next_cursor?: string }
    }>('conversations.list', token, {
      params: {
        types,
        exclude_archived: excludeArchived ? 'true' : 'false',
        limit: '200',
        ...(cursor ? { cursor } : {}),
      },
    })
    for (const raw of data.channels ?? []) {
      channels.push(mapSlackChannel(raw))
    }
    const next = data.response_metadata?.next_cursor?.trim()
    if (!next) break
    cursor = next
  }

  return channels
}
