import type { AgentCommand, AgentLimits, AgentModel } from '@lunal/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'

export interface CredentialField {
  key: string
  label: string
  secret: boolean
  required: boolean
  placeholder?: string
  help?: string
  /** `keysUrl`: where to get a key when this option is picked, in place of the connector's. */
  options?: { value: string; label: string; keysUrl?: string }[]
  /** Something long pasted whole, like a login file: a text box. */
  long?: boolean
  /** Shown (and sent) only while another field has one of these values. */
  showWhen?: { field: string; values: string[] }
}

/** Anything a user connects a key for: a sandbox provider or an agent. */
export interface ConnectorInfo {
  id: string
  name: string
  description: string
  website: string
  keysUrl: string
  fields: CredentialField[]
  primaryField: string
  /** How it's connected when not with a key: `pairing` is a command run on the user's own machine. */
  connect?: 'pairing'
  /** Agents only: sign in with an existing subscription instead of an API key. */
  subscription?: SubscriptionLogin
}

export interface SubscriptionLogin {
  label: string
  /** Installed first; none: `command` runs once through npx and the like. */
  npmPackage?: string
  command: string
  field: CredentialField
}

export type CredentialKind = 'SANDBOX' | 'AGENT'

export interface AgentInfo extends ConnectorInfo {
  modelPlaceholder: string
  /** Models listed by the agent or the key's provider. */
  models: { id: string; label: string; description?: string; efforts?: string[]; defaultEffort?: string }[]
  /** Legacy routing aliases omitted from the picker, and the concrete model they named when available. */
  modelAliases?: { ids: string[]; replacement?: string }
  /** The shared model list covers this agent: every model shows before its first task. */
  modelsComplete?: boolean
  /** Built-in slash commands, until the agent lists its own. */
  commands?: AgentCommand[]
  /** Lowest first; empty when the agent has none. */
  efforts: string[]
  defaultEffort?: string
}

export type MachineSize = 'xsmall' | 'small' | 'medium' | 'large' | 'xlarge'

/** A machine as a provider runs it. */
export interface Machine {
  cpus: number
  memoryGB: number
}

export interface SizeOption extends Machine {
  id: MachineSize
  /** Why it can't be picked; absent when it can. */
  unavailable?: string
}

export interface ProviderSizes {
  /** Every size, with its price; empty when the size is fixed. */
  sizes: SizeOption[]
  /** The one machine every sandbox gets, when the size is fixed. */
  fixedSize?: Machine
  /** A key's: operating systems the provider runs but its plan doesn't, each with why ("Needs Pro plan"). */
  lockedPlatforms?: Partial<Record<Exclude<SandboxOs, 'linux'>, string>>
}

export type SandboxOs = 'linux' | 'macos' | 'windows'

/** An operating system besides Linux that a provider's sandboxes run. */
export interface PlatformInfo {
  os: Exclude<SandboxOs, 'linux'>
  /** The sizes it runs; absent: one machine (`fixedLabel`). */
  sizes?: string[]
  fixedLabel?: string
  pauseWhenIdle?: boolean
  /** Its plan and price, short. */
  note: string
}

export interface ProviderInfo extends ConnectorInfo, ProviderSizes {
  templateLabel: string
  defaultTemplate: string
  capabilities: { portsAtCreate: boolean; pauseWhenIdle: boolean; snapshots: boolean }
  /** Operating systems besides Linux its sandboxes run. */
  platforms?: PlatformInfo[]
}

/** Each operating system's name. */
export const OS_NAMES: Record<SandboxOs, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' }

export interface Credential {
  id: string
  kind: CredentialKind
  provider: string
  label: string
  hint: string
  status: 'VALID' | 'INVALID'
  lastVerifiedAt: string | null
  lastError: string | null
  /** A machine of the user's own: whether its worker is connected, and what it has. */
  machine?: (Machine & { online: boolean; lastSeenAt: string }) | null
  /** Agent keys: the account's usage limits as last reported. */
  limits?: AgentLimits | null
  /** Agent keys: the models this account can use, from its provider at first, then as the agent lists them once it has run. */
  models?: AgentModel[] | null
  /** Agent keys: the slash commands the agent listed, once it has run. */
  commands?: AgentCommand[] | null
  /** Agent keys: Lunal is starting the agent in a short-lived sandbox to list this account's models. */
  modelsDiscovering?: boolean
  createdAt: string
}

export type SandboxStatus = 'STARTING' | 'RUNNING' | 'STOPPED' | 'TERMINATED' | 'ERROR'

export interface Sandbox {
  id: string
  provider: string
  credentialId: string
  externalId: string | null
  status: SandboxStatus
  template: string | null
  os: 'linux' | 'macos' | 'windows'
  lastError: string | null
  /** Each cloned repo, in order. */
  repos: {
    fullName: string
    baseBranch: string
    branch: string
    path: string
    pullRequestUrl: string | null
  }[]
  /** Where the agent works: the repo, or the folder holding several. Null until cloned. */
  workPath: string | null
  createdAt: string
  /** Last used through Lunal, to about a minute. */
  lastActiveAt: string
  terminatedAt: string | null
}

/** One in the list of sandboxes, with the task it works for. */
export interface ListedSandbox extends Sandbox {
  task: { id: string; title: string } | null
}

const PROVIDERS_KEY = ['providers'] as const
const AGENTS_KEY = ['agents'] as const
const CREDENTIALS_KEY = ['provider-credentials'] as const
const SANDBOXES_KEY = ['sandboxes', 'active'] as const
const SANDBOXES_SYNC_KEY = ['sandboxes', 'sync'] as const

// Provider calls (verify, create) can take well over the default 12s.
const SLOW = { timeout: 120_000 }

export const useProviderCatalog = () =>
  useQuery({
    queryKey: PROVIDERS_KEY,
    queryFn: async () => (await api.get('/providers')).data.data as ProviderInfo[],
    staleTime: Infinity,
  })

const defaultModelId = (id: string) => /^(?:default)?$/i.test(id.trim())
const defaultModelAlias = (model: AgentModel) => defaultModelId(model.id) || /^default(?:\s*\(.+\))?$/i.test(model.label.trim())

/** A connected account uses only models listed for that account. */
export const withKeyModels = (agent: AgentInfo | undefined, key: Credential | undefined): AgentInfo | undefined => {
  if (!agent) return undefined
  const accountModels = key?.models ?? []
  const listed = accountModels.filter((model) => !defaultModelAlias(model))
  const models = key ? listed : agent.models.filter((model) => !defaultModelAlias(model))
  const aliases = (key ? accountModels : agent.models).filter(defaultModelAlias)
  const replacement = aliases
    .map((alias) => /^default\s*\((.+)\)$/i.exec(alias.label.trim())?.[1]?.toLowerCase())
    .map((name) => models.find((model) => model.label.toLowerCase() === name)?.id)
    .find(Boolean)
  return { ...agent, models, modelAliases: { ids: aliases.map((model) => model.id), replacement } }
}

/** The model a saved id means: by its id, or another it goes by. */
export const findModel = (models: AgentModel[] | undefined, id: string) =>
  models?.find((model) => model.id === id) ?? models?.find((model) => model.aliases?.includes(id))

/** The listed id for a saved choice; an unset, Default or unlisted one gets the agent's default. */
export const resolveModel = (agent: AgentInfo | undefined, id: string) =>
  !agent ? id : (findModel(agent.models, id)?.id ?? agent.modelAliases?.replacement ?? agent.models[0]?.id ?? '')

/** Whether a key has a model list of its own yet (from its provider or the agent), not just the agent's built-in few. */
export const hasListedModels = (key: Credential | undefined, agent?: AgentInfo) =>
  key ? !!key.models?.some((model) => !defaultModelAlias(model)) : !!agent?.modelsComplete

/**
 * The efforts a model takes and the one it starts at: the model's own, as its
 * agent listed them, else the agent's. '' for a model id means the first model.
 */
export const effortChoices = (agent: AgentInfo | undefined, modelId: string) => {
  const model = agent?.models.find((m) => m.id === modelId) ?? agent?.models[0]
  const efforts = model?.efforts ?? agent?.efforts ?? []
  const modelDefault = model?.defaultEffort && efforts.includes(model.defaultEffort) ? model.defaultEffort : undefined
  const wanted = model?.defaultEffort ?? agent?.defaultEffort
  const defaultEffort = wanted && efforts.includes(wanted) ? wanted : efforts.includes('medium') ? 'medium' : (efforts[0] ?? '')
  return { efforts, defaultEffort, modelDefault }
}

export const useAgentCatalog = () =>
  useQuery({
    queryKey: AGENTS_KEY,
    queryFn: async () => (await api.get('/agents')).data.data as AgentInfo[],
    staleTime: Infinity,
  })

export const credentialsQuery = {
  queryKey: CREDENTIALS_KEY,
  queryFn: async () => (await api.get('/credentials')).data.data as Credential[],
}

/** All of the user's credentials, both kinds. */
export const useCredentials = () =>
  useQuery({
    ...credentialsQuery,
    // Agent keys' usage keeps itself current: the server reads it again when it's a few minutes
    // old, and this picks the new numbers up, while the page is open and when you come back to it.
    staleTime: 30_000,
    // Sooner while an agent's models are being found, so the picker fills in as soon as they are,
    // and while a machine is offline, so it shows when it's back.
    refetchInterval: ({ state: { data } }) =>
      data?.some((key) => key.modelsDiscovering) ? 5_000 : data?.some((key) => key.machine?.online === false) ? 15_000 : 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })

/** The sizes a sandbox key can start: those beyond its account's limits are locked. */
export const useCredentialSizes = (credentialId: string) =>
  useQuery({
    queryKey: [...CREDENTIALS_KEY, credentialId, 'sizes'],
    queryFn: async () => (await api.get(`/credentials/${credentialId}/sizes`)).data.data as ProviderSizes,
    enabled: !!credentialId,
    staleTime: 10 * 60_000,
  })

export const useActiveSandboxes = () =>
  useQuery({
    queryKey: SANDBOXES_KEY,
    queryFn: async () => (await api.get('/sandboxes', { params: { active: 'true' } })).data.data as ListedSandbox[],
    // Keep "starting" rows moving without hammering the API otherwise.
    refetchInterval: (query) => (query.state.data?.some((s) => s.status === 'STARTING') ? 3000 : false),
  })

/**
 * Keeps the list in step with the providers while it's open, and on coming
 * back to the page: one deleted in the provider's dashboard leaves it too.
 */
export const useSandboxSync = () => {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: SANDBOXES_SYNC_KEY,
    queryFn: async ({ signal }) => {
      const list = (await api.post('/sandboxes/sync', undefined, { ...SLOW, signal })).data.data as ListedSandbox[]
      // Cancelled by a terminate: this answer still has that sandbox.
      if (!signal.aborted) queryClient.setQueryData(SANDBOXES_KEY, list)
      return Date.now()
    },
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    retry: false,
  })
}

const useInvalidate = () => {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY })
    void queryClient.invalidateQueries({ queryKey: SANDBOXES_KEY })
  }
}

export const useConnectProvider = () => {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async (input: { kind: CredentialKind; provider: string; label?: string; fields: Record<string, string> }) =>
      (await api.post('/credentials', input, SLOW)).data.data as Credential,
    onSuccess: invalidate,
  })
}

export const useUpdateCredential = () => {
  const queryClient = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, ...input }: { id: string; label?: string; fields?: Record<string, string> }) =>
      (await api.patch(`/credentials/${id}`, input, SLOW)).data.data as Credential,
    // A new name shows at once; new keys wait for the server to check them.
    onMutate: async ({ id, label }) => {
      if (label === undefined) return undefined
      await queryClient.cancelQueries({ queryKey: CREDENTIALS_KEY })
      const previous = queryClient.getQueryData<Credential[]>(CREDENTIALS_KEY)
      queryClient.setQueryData<Credential[]>(CREDENTIALS_KEY, (list) => list?.map((c) => (c.id === id ? { ...c, label } : c)))
      return previous
    },
    onError: (_error, _input, previous) => previous && queryClient.setQueryData(CREDENTIALS_KEY, previous),
    onSuccess: invalidate,
  })
}

export const useVerifyCredential = () => {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async (id: string) => (await api.post(`/credentials/${id}/verify`, undefined, SLOW)).data.data as Credential,
    onSuccess: invalidate,
  })
}

export const useDeleteCredential = () => {
  const queryClient = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, destroySandboxes }: { id: string; destroySandboxes: boolean }) => {
      await api.delete(`/credentials/${id}`, { params: { destroySandboxes }, ...SLOW })
    },
    // Gone at once; back if the server refuses.
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: CREDENTIALS_KEY })
      const previous = queryClient.getQueryData<Credential[]>(CREDENTIALS_KEY)
      queryClient.setQueryData<Credential[]>(CREDENTIALS_KEY, (list) => list?.filter((c) => c.id !== id))
      return previous
    },
    onError: (_error, _input, previous) => queryClient.setQueryData(CREDENTIALS_KEY, previous),
    onSuccess: invalidate,
  })
}

export const useDestroySandbox = () => {
  const queryClient = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async (id: string) => (await api.delete(`/sandboxes/${id}`, SLOW)).data.data as Sandbox,
    // Leaves the active list at once; back if the server refuses.
    onMutate: async (id) => {
      await Promise.all([SANDBOXES_KEY, SANDBOXES_SYNC_KEY].map((queryKey) => queryClient.cancelQueries({ queryKey })))
      const previous = queryClient.getQueryData<ListedSandbox[]>(SANDBOXES_KEY)
      queryClient.setQueryData<ListedSandbox[]>(SANDBOXES_KEY, (list) => list?.filter((s) => s.id !== id))
      return previous
    },
    onError: (_error, _id, previous) => queryClient.setQueryData(SANDBOXES_KEY, previous),
    onSettled: invalidate,
  })
}

/** A machine as the size menus show it: "2 CPU / 8 GB". */
export const machineLabel = (machine: Pick<Machine, 'cpus' | 'memoryGB'>) => `${machine.cpus} CPU / ${machine.memoryGB} GB`
