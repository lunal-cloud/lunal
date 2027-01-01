/*
 * Real Postgres integration test for Phase 4 Slack workspace policy, channel
 * rules, member/admin privacy isolation, and shared slack-auth-service.
 *
 * Run explicitly against a migrated database:
 *   pnpm --filter core exec tsx test/slack-policy-pg.test.mjs
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

process.env.SLACK_ENABLED = 'true'
process.env.SLACK_CLIENT_ID = '111.222'
process.env.SLACK_CLIENT_SECRET = 'test-client-secret'
process.env.SLACK_SIGNING_SECRET = 'test-signing-secret-phase4'
process.env.SLACK_REDIRECT_URL = 'http://localhost:3000/slack/callback'

const { prisma } = await import('../src/lib/prisma.js')
const { encryptSlackBotCredential } = await import('../src/lib/slack.js')
const { authorizeSlackAction, requireSlackTaskOwner } = await import('../src/services/slack-auth-service.js')
const {
  deleteSlackChannelRule,
  getSlackInstallationDetail,
  getSlackOverview,
  listAvailableSlackChannels,
  updatePersonalSlackLinkDefaults,
  updateSlackWorkspacePolicy,
  upsertSlackChannelRule,
} = await import('../src/services/slack-policy-service.js')

const runTag = randomUUID().slice(0, 8)
const teamIdA = `T_PH4_A_${runTag}`
const teamIdB = `T_PH4_B_${runTag}`
const origFetch = globalThis.fetch

const createdUserIds = []
const createdInstallationIds = []

const createUser = async (label) => {
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_ph4_${label}_${runTag}_${randomUUID().slice(0, 6)}`,
      email: `${label}-${runTag}@example.test`,
      emailVerified: true,
      firstName: label,
      clerkUpdatedAt: new Date(),
    },
  })
  createdUserIds.push(user.id)
  return user
}

const createInstallation = async (teamId, name, scopes, adminUserId) => {
  const id = randomUUID()
  const botToken = `xoxb-ph4-${randomUUID()}`
  const inst = await prisma.slackInstallation.create({
    data: {
      id,
      slackTeamId: teamId,
      teamName: name,
      status: 'ACTIVE',
      version: 1,
      policyVersion: 1,
      grantedScopes: scopes,
      secret: encryptSlackBotCredential(id, teamId, {
        botToken,
        teamId,
        scope: scopes.join(' '),
        tokenType: 'bot',
      }),
      admins: {
        create: {
          userId: adminUserId,
          grantedByUserId: adminUserId,
        },
      },
    },
  })
  createdInstallationIds.push(inst.id)
  return inst
}

const cleanup = async () => {
  globalThis.fetch = origFetch
  await prisma.slackInstallation.deleteMany({ where: { id: { in: createdInstallationIds } } }).catch(() => {})
  await prisma.slackInstallation.deleteMany({ where: { slackTeamId: { in: [teamIdA, teamIdB] } } }).catch(() => {})
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {})
  await prisma.$disconnect()
}

try {
  await prisma.$executeRawUnsafe('RESET search_path')

  const admin = await createUser('admin')
  const member = await createUser('member')
  const outsider = await createUser('outsider')

  const requiredScopes = [
    'app_mentions:read',
    'channels:read',
    'chat:write',
    'commands',
    'groups:read',
    'im:history',
    'im:read',
    'im:write',
  ]

  const instA = await createInstallation(teamIdA, 'Alpha WS', requiredScopes, admin.id)
  const instB = await createInstallation(teamIdB, 'Beta WS', requiredScopes, outsider.id)

  const adminLink = await prisma.slackIdentityLink.create({
    data: {
      installationId: instA.id,
      slackTeamId: teamIdA,
      slackUserId: `U_ADMIN_${runTag}`,
      userId: admin.id,
      status: 'ACTIVE',
      version: 1,
    },
  })
  const memberLink = await prisma.slackIdentityLink.create({
    data: {
      installationId: instA.id,
      slackTeamId: teamIdA,
      slackUserId: `U_MEMBER_${runTag}`,
      userId: member.id,
      status: 'ACTIVE',
      version: 1,
    },
  })

  const adminCred = await prisma.providerCredential.create({
    data: {
      userId: admin.id,
      kind: 'AGENT',
      provider: 'claude',
      label: 'Admin Key',
      secret: 'v1.a.b.c',
      hint: 'sk-...a',
    },
  })
  const memberEnv = await prisma.environment.create({
    data: {
      userId: member.id,
      name: `member-env-${runTag}`,
      repos: [{ repo: 'acme/app', branch: 'main' }],
    },
  })
  const adminEnv = await prisma.environment.create({
    data: {
      userId: admin.id,
      name: `admin-env-${runTag}`,
      repos: [{ repo: 'acme/admin', branch: 'main' }],
    },
  })

  // 1. Optional scope gating on workspace policy (im:history does NOT unlock channel context!).
  await assert.rejects(
    () => updateSlackWorkspacePolicy(instA.id, admin.id, { threadContextEnabled: true }),
    (err) => err?.code === 'missing_optional_scope',
  )
  await assert.rejects(
    () => updateSlackWorkspacePolicy(instA.id, admin.id, { fileImportEnabled: true }),
    (err) => err?.code === 'missing_optional_scope',
  )

  // Admin cannot attach another user's private credential (member has none, outsider creates one).
  const outsiderCred = await prisma.providerCredential.create({
    data: {
      userId: outsider.id,
      kind: 'AGENT',
      provider: 'claude',
      label: 'Outsider Key',
      secret: 'v1.x.y.z',
      hint: 'sk-...x',
    },
  })
  await assert.rejects(
    () => updateSlackWorkspacePolicy(instA.id, admin.id, { defaultAgentCredentialId: outsiderCred.id }),
    (err) => err?.status === 404,
  )

  // Valid policy update bumps policyVersion.
  const policyUpdated = await updateSlackWorkspacePolicy(instA.id, admin.id, {
    dmEnabled: true,
    threadContextEnabled: true,
    restrictToAllowedUsers: true,
    allowedSlackUserIds: [adminLink.slackUserId, memberLink.slackUserId, adminLink.slackUserId],
    defaultAgentCredentialId: adminCred.id,
  })
  assert.equal(policyUpdated.installation.policyVersion, 2)
  const dmContext = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
    isDm: true,
    requireContext: true,
  })
  assert.equal(dmContext.allowed, true)
  assert.equal(dmContext.capabilities.publicChannelHistory, false)
  assert.equal(policyUpdated.installation.allowedSlackUserIds.length, 2, 'allowlist deduped')

  // 2. Non-admin member vs outsider isolation.
  await assert.rejects(
    () => updateSlackWorkspacePolicy(instA.id, member.id, { dmEnabled: false }),
    (err) => err?.code === 'not_integration_admin',
  )
  await assert.rejects(
    () => getSlackInstallationDetail(instA.id, outsider.id),
    (err) => err?.status === 404,
  )
  await assert.rejects(
    () => getSlackInstallationDetail(instB.id, admin.id),
    (err) => err?.status === 404,
  )

  const memberDetail = await getSlackInstallationDetail(instA.id, member.id)
  assert.equal(memberDetail.installation.isAdmin, false)
  assert.deepEqual(memberDetail.installation.allowedSlackUserIds, [], 'member must not see allowlist')
  assert.equal(memberDetail.installation.defaultAgentCredentialId, null, 'member must not see admin credential ID')
  assert.deepEqual(memberDetail.channelRules, [], 'member must not see admin channel rules')
  assert.equal(memberDetail.link?.slackUserId, memberLink.slackUserId)

  const memberOverview = await getSlackOverview(member.id)
  assert.equal(memberOverview.installations.length, 1)
  assert.equal(memberOverview.installations[0].installation.id, instA.id)

  // 3. Personal default environment: own allowed, other user's rejected.
  await assert.rejects(
    () =>
      updatePersonalSlackLinkDefaults({
        installationId: instA.id,
        userId: member.id,
        defaultEnvironmentId: adminEnv.id,
      }),
    (err) => err?.status === 404,
  )
  const updatedDefaults = await updatePersonalSlackLinkDefaults({
    installationId: instA.id,
    userId: member.id,
    defaultEnvironmentId: memberEnv.id,
  })
  assert.equal(updatedDefaults.defaultEnvironmentId, memberEnv.id)

  // 4. Channel listing filters out Slack Connect, archived, and non-member channels.
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('conversations.list')) {
      return new Response(
        JSON.stringify({
          ok: true,
          channels: [
            { id: 'C_OK_1', name: 'eng', is_member: true, is_archived: false, is_shared: false },
            { id: 'C_SHARED', name: 'partner', is_member: true, is_ext_shared: true },
            { id: 'C_ORG', name: 'org', is_member: true, is_org_shared: true },
            { id: 'C_OUT', name: 'not-in', is_member: false },
            { id: 'C_ARCH', name: 'old', is_member: true, is_archived: true },
          ],
          response_metadata: { next_cursor: '' },
        }),
        { status: 200 },
      )
    }
    throw new Error(`unexpected fetch: ${u}`)
  }
  const available = await listAvailableSlackChannels(instA.id, admin.id)
  assert.deepEqual(available, [{ id: 'C_OK_1', name: 'eng', isPrivate: false }])

  // 5. Channel rule validation: reject Slack Connect, non-member, wrong scope.
  const mockChannelInfo = (channel) => {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, channel }), { status: 200 })
  }
  mockChannelInfo({ id: 'C_SHARED', name: 'partner', is_member: true, is_ext_shared: true })
  await assert.rejects(
    () => upsertSlackChannelRule(instA.id, admin.id, 'C_SHARED', { enabled: true }),
    (err) => err?.code === 'slack_connect_not_supported',
  )
  mockChannelInfo({ id: 'C_OUT', name: 'nope', is_member: false })
  await assert.rejects(
    () => upsertSlackChannelRule(instA.id, admin.id, 'C_OUT', { enabled: true }),
    (err) => err?.code === 'bot_not_in_channel',
  )

  // Grant ONLY channels:history (public) — must reject private channel context!
  await prisma.slackInstallation.update({
    where: { id: instA.id },
    data: { grantedScopes: [...requiredScopes, 'channels:history'] },
  })
  mockChannelInfo({ id: 'G_PRIV', name: 'secret', is_private: true, is_member: true })
  await assert.rejects(
    () => upsertSlackChannelRule(instA.id, admin.id, 'G_PRIV', { enabled: true, threadContextEnabled: true }),
    (err) => err?.code === 'missing_optional_scope',
  )

  // Public channel with channels:history succeeds; rename preserves rule ID & bumps versions!
  mockChannelInfo({ id: 'C_ENG1', name: 'engineering', is_private: false, is_member: true })
  const ruleV1 = await upsertSlackChannelRule(instA.id, admin.id, 'C_ENG1', {
    enabled: true,
    allowSteering: true,
    threadContextEnabled: true,
    defaultEnvironmentId: adminEnv.id,
  })
  assert.equal(ruleV1.policyVersion, 1)
  assert.equal(ruleV1.channelName, 'engineering')

  // Private channel inheriting workspace threadContextEnabled: true with only channels:history must fail!
  await prisma.slackInstallation.update({
    where: { id: instA.id },
    data: { threadContextEnabled: true },
  })
  mockChannelInfo({ id: 'G_PRIV_INH', name: 'priv-inh', is_private: true, is_member: true })
  await assert.rejects(
    () => upsertSlackChannelRule(instA.id, admin.id, 'G_PRIV_INH', { enabled: true }),
    (err) => err?.code === 'missing_optional_scope',
  )
  // Overriding threadContextEnabled: false on that private channel succeeds.
  const privDisabledCtx = await upsertSlackChannelRule(instA.id, admin.id, 'G_PRIV_INH', {
    enabled: true,
    threadContextEnabled: false,
  })
  assert.equal(privDisabledCtx.enabled, true)
  assert.equal(privDisabledCtx.threadContextEnabled, false)
  // Disable-only update succeeds even after the channel becomes archived / bot removed!
  mockChannelInfo({ id: 'G_PRIV_INH', name: 'priv-inh', is_private: true, is_member: false, is_archived: true })
  const privTurnedOff = await upsertSlackChannelRule(instA.id, admin.id, 'G_PRIV_INH', { enabled: false })
  assert.equal(privTurnedOff.enabled, false)
  assert.equal(privTurnedOff.policyVersion, 2)
  await prisma.slackInstallation.update({
    where: { id: instA.id },
    data: { threadContextEnabled: false },
  })

  mockChannelInfo({ id: 'C_ENG1', name: 'platform-eng', is_private: false, is_member: true })
  const ruleV2 = await upsertSlackChannelRule(instA.id, admin.id, 'C_ENG1', { enabled: true })
  assert.equal(ruleV2.id, ruleV1.id, 'channel rename must keep same rule ID')
  assert.equal(ruleV2.channelName, 'platform-eng')
  assert.equal(ruleV2.policyVersion, 2)

  // Non-admin cannot see admin's channel default environment or mutate channels.
  await assert.rejects(
    () => upsertSlackChannelRule(instA.id, member.id, 'C_ENG1', { enabled: false }),
    (err) => err?.code === 'not_integration_admin',
  )

  // 6. Shared slack-auth-service contract checks.
  const dmDecision = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
    isDm: true,
  })
  assert.equal(dmDecision.allowed, true)
  assert.equal(dmDecision.versions.channelPolicyVersion, null)

  const chDecision = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
    channelId: 'C_ENG1',
    isPrivateChannel: false,
    requireSteering: true,
    requireContext: true,
  })
  assert.equal(chDecision.allowed, true)
  assert.equal(chDecision.versions.channelPolicyVersion, 2)

  // Fail closed when neither isDm nor channelId is provided.
  const missingTarget = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
  })
  assert.equal(missingTarget.allowed, false)
  assert.equal(missingTarget.reason, 'channel_not_enabled')

  // Fail closed when requireContext is true and isPrivateChannel is omitted.
  const missingVisibility = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
    channelId: 'C_ENG1',
    requireContext: true,
  })
  assert.equal(missingVisibility.allowed, false)
  assert.equal(missingVisibility.reason, 'missing_scope')

  // Re-check with exact matching versions succeeds; any stale version fails!
  assert.equal(
    (
      await authorizeSlackAction({
        slackTeamId: teamIdA,
        slackUserId: memberLink.slackUserId,
        channelId: 'C_ENG1',
        expectedVersions: chDecision.versions,
      })
    ).allowed,
    true,
  )
  assert.equal(
    (
      await authorizeSlackAction({
        slackTeamId: teamIdA,
        slackUserId: memberLink.slackUserId,
        channelId: 'C_ENG1',
        expectedVersions: { ...chDecision.versions, channelPolicyVersion: 1 },
      })
    ).reason,
    'stale_version',
  )
  assert.equal(
    (
      await authorizeSlackAction({
        slackTeamId: teamIdA,
        slackUserId: memberLink.slackUserId,
        channelId: 'C_ENG1',
        expectedVersions: { ...chDecision.versions, identityLinkVersion: 99 },
      })
    ).reason,
    'stale_version',
  )
  // DM version cannot be reused for a channel.
  assert.equal(
    (
      await authorizeSlackAction({
        slackTeamId: teamIdA,
        slackUserId: memberLink.slackUserId,
        channelId: 'C_ENG1',
        expectedVersions: dmDecision.versions,
      })
    ).reason,
    'stale_version',
  )

  // Task owner check rejects another linked user.
  const wrongOwner = await requireSlackTaskOwner({
    taskOwnerUserId: admin.id,
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
    channelId: 'C_ENG1',
    requireSteering: true,
  })
  assert.equal(wrongOwner.allowed, false)
  assert.equal(wrongOwner.reason, 'not_task_owner')

  // Allowlist denies un-allowlisted linked user.
  const unlisted = await prisma.slackIdentityLink.create({
    data: {
      installationId: instA.id,
      slackTeamId: teamIdA,
      slackUserId: `U_UNLISTED_${runTag}`,
      userId: outsider.id,
      status: 'ACTIVE',
    },
  })
  const deniedAllowlist = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: unlisted.slackUserId,
    isDm: true,
  })
  assert.equal(deniedAllowlist.allowed, false)
  assert.equal(deniedAllowlist.reason, 'user_not_allowed')

  // Delete channel rule bumps workspace policyVersion and denies further channel actions.
  const instBeforeDel = await prisma.slackInstallation.findUnique({ where: { id: instA.id } })
  await deleteSlackChannelRule(instA.id, admin.id, 'C_ENG1')
  const instAfterDel = await prisma.slackInstallation.findUnique({ where: { id: instA.id } })
  assert.equal(instAfterDel.policyVersion, instBeforeDel.policyVersion + 1)
  const afterDelAuth = await authorizeSlackAction({
    slackTeamId: teamIdA,
    slackUserId: memberLink.slackUserId,
    channelId: 'C_ENG1',
  })
  assert.equal(afterDelAuth.allowed, false)
  assert.equal(afterDelAuth.reason, 'channel_not_enabled')

  console.log('PASS: Phase 4 Postgres policy, isolation, and auth-service tests all passed')
} finally {
  await cleanup()
}
