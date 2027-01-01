import { createHash } from 'node:crypto'
import type { SlackCapabilityFlags, SlackChannelRuleView, SlackIdentityLinkView, SlackInstallationView } from '@lunal/shared'
import { env, slackConfigured, slackEnabled } from '../config/env.js'
import type { SlackChannelRule, SlackIdentityLink, SlackInstallation } from '../generated/prisma/client.js'
import { decrypt, encrypt } from './crypto.js'
import { HttpError } from './http-error.js'

export { slackConfigured, slackEnabled }

/**
 * Required bot OAuth scopes for core Slack connection functionality.
 *
 * Note: `im:history` is required by Slack's Events API to receive inbound DM
 * messages (`message.im`). It does not grant permission to read channel thread
 * history as task context — that stays gated behind the optional
 * `channels:history` / `groups:history` scopes and explicit admin opt-in.
 */
export const SLACK_REQUIRED_BOT_SCOPES = [
  'app_mentions:read',
  'channels:read',
  'chat:write',
  'commands',
  'groups:read',
  'im:history',
  'im:read',
  'im:write',
] as const

/** Optional bot scopes unlocked only when admins opt in and reinstall the app. */
export const SLACK_OPTIONAL_BOT_SCOPES = ['channels:history', 'groups:history', 'files:read', 'users:read'] as const

export const getSlackConfig = () => {
  if (!slackEnabled || !env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET || !env.SLACK_SIGNING_SECRET) {
    throw new HttpError(503, 'slack_not_configured', 'Slack integration is not enabled on this server.')
  }
  return {
    clientId: env.SLACK_CLIENT_ID,
    clientSecret: env.SLACK_CLIENT_SECRET,
    signingSecret: env.SLACK_SIGNING_SECRET,
    redirectUrl: env.SLACK_REDIRECT_URL ?? `${env.WEB_ORIGINS[0]}/slack/callback`,
  }
}

export interface SlackBotCredential {
  botToken: string
  teamId: string
  botUserId?: string
  appId?: string
  scope: string
  tokenType: 'bot'
}

/**
 * AES-256-GCM AAD context binding an encrypted Slack bot credential to a
 * specific installation row and immutable Slack workspace ID.
 */
export const slackInstallationSecretContext = (installationId: string, slackTeamId: string) =>
  `slack-installation:${installationId}:${slackTeamId}`

export const encryptSlackBotCredential = (installationId: string, slackTeamId: string, credential: SlackBotCredential): string =>
  encrypt(JSON.stringify(credential), slackInstallationSecretContext(installationId, slackTeamId))

export const decryptSlackBotCredential = (installationId: string, slackTeamId: string, envelope: string): SlackBotCredential =>
  JSON.parse(decrypt(envelope, slackInstallationSecretContext(installationId, slackTeamId))) as SlackBotCredential

/** SHA-256 hex digest used to store opaque OAuth/link challenge tokens without keeping raw secrets. */
export const hashSlackChallengeToken = (token: string): string => createHash('sha256').update(token).digest('hex')

/** Normalizes a Slack OAuth scope list (comma- or space-separated, or array) into sorted unique entries. */
export const normalizeSlackScopes = (scopes: string | readonly string[]): string[] => {
  const raw = typeof scopes === 'string' ? scopes.split(/[\s,]+/) : scopes
  return [...new Set(raw.map((scope) => scope.trim()).filter(Boolean))].sort()
}

export const slackCapabilitiesFromScopes = (grantedScopes: readonly string[]): SlackCapabilityFlags => {
  const has = (scope: string) => grantedScopes.includes(scope)
  return {
    mentions: has('app_mentions:read'),
    dms: has('im:read') && has('im:write') && has('im:history'),
    posting: has('chat:write'),
    slashCommands: has('commands'),
    channels: has('channels:read') && has('groups:read'),
    publicChannelHistory: has('channels:history'),
    privateChannelHistory: has('groups:history'),
    fileImport: has('files:read'),
  }
}

export const missingRequiredSlackScopes = (grantedScopes: readonly string[]): string[] =>
  SLACK_REQUIRED_BOT_SCOPES.filter((scope) => !grantedScopes.includes(scope))

/**
 * Serializes a Slack installation for web responses. Explicitly picks safe
 * metadata and computed capability flags so `secret` / bot tokens can never leak.
 */
export const toSlackInstallationView = (installation: SlackInstallation, options: { isAdmin: boolean }): SlackInstallationView => {
  const grantedScopes = normalizeSlackScopes(installation.grantedScopes)
  return {
    id: installation.id,
    slackTeamId: installation.slackTeamId,
    teamName: installation.teamName,
    botUserId: installation.botUserId,
    status: installation.status,
    version: installation.version,
    policyVersion: installation.policyVersion,
    grantedScopes,
    capabilities: slackCapabilitiesFromScopes(grantedScopes),
    missingRequiredScopes: missingRequiredSlackScopes(grantedScopes),
    dmEnabled: installation.dmEnabled,
    threadContextEnabled: installation.threadContextEnabled,
    fileImportEnabled: installation.fileImportEnabled,
    defaultOutputMode: installation.defaultOutputMode,
    restrictToAllowedUsers: options.isAdmin ? installation.restrictToAllowedUsers : false,
    allowedSlackUserIds: options.isAdmin ? [...installation.allowedSlackUserIds] : [],
    defaultAgentCredentialId: options.isAdmin ? installation.defaultAgentCredentialId : null,
    defaultModel: options.isAdmin ? installation.defaultModel : null,
    defaultEffort: options.isAdmin ? installation.defaultEffort : null,
    isAdmin: options.isAdmin,
    lastVerifiedAt: installation.lastVerifiedAt?.toISOString() ?? null,
    lastRevokedAt: installation.lastRevokedAt?.toISOString() ?? null,
    lastError: options.isAdmin ? installation.lastError : null,
    disconnectedAt: installation.disconnectedAt?.toISOString() ?? null,
    createdAt: installation.createdAt.toISOString(),
    updatedAt: installation.updatedAt.toISOString(),
  }
}

/** Serializes a personal Slack identity link for web responses. */
export const toSlackIdentityLinkView = (link: SlackIdentityLink): SlackIdentityLinkView => ({
  id: link.id,
  installationId: link.installationId,
  slackTeamId: link.slackTeamId,
  slackUserId: link.slackUserId,
  slackDisplayName: link.slackDisplayName,
  slackUsername: link.slackUsername,
  status: link.status,
  version: link.version,
  defaultEnvironmentId: link.defaultEnvironmentId,
  linkedAt: link.linkedAt.toISOString(),
  unlinkedAt: link.unlinkedAt?.toISOString() ?? null,
})

/** Serializes a Slack channel policy rule for web responses. */
export const toSlackChannelRuleView = (rule: SlackChannelRule): SlackChannelRuleView => ({
  id: rule.id,
  installationId: rule.installationId,
  slackTeamId: rule.slackTeamId,
  slackChannelId: rule.slackChannelId,
  channelName: rule.channelName,
  enabled: rule.enabled,
  allowSteering: rule.allowSteering,
  threadContextEnabled: rule.threadContextEnabled,
  fileImportEnabled: rule.fileImportEnabled,
  outputMode: rule.outputMode,
  defaultEnvironmentId: rule.defaultEnvironmentId,
  defaultAgentCredentialId: rule.defaultAgentCredentialId,
  defaultModel: rule.defaultModel,
  defaultEffort: rule.defaultEffort,
  policyVersion: rule.policyVersion,
})
