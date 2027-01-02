import type { AgentCommand, AgentLimits, AgentModel, RunState } from '@lunal/shared'

/* What core's API sends (the web app's hooks have the same shapes, with more said about each). */

export type TaskStatus = 'IDLE' | 'RUNNING' | 'FAILED'

export interface TaskSummary {
  id: string
  title: string
  status: TaskStatus
  repoFullName: string
  environmentId?: string | null
  agentCredentialId?: string
  branch?: string | null
  archived: boolean
  pinned: boolean
  /** The agent is still naming it. */
  naming?: boolean
  createdAt: string
  updatedAt: string
}

export interface FileInfo {
  id: string
  name: string
  mime: string
  size: number
}

export type OldStep =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; summary: string; status: 'running' | 'done' | 'error' }

export interface TaskMessage {
  id: string
  chatId: string
  role: 'USER' | 'AGENT'
  status: 'RUNNING' | 'DONE' | 'FAILED'
  content: string
  /** What a running reply is doing before its run starts. */
  phase: string | null
  /** From before runs. */
  steps: OldStep[] | null
  run: RunState | null
  error: string | null
  durationMs: number | null
  attachments?: FileInfo[]
  createdAt: string
}

export interface TaskChat {
  id: string
  number: number
  title: string | null
  status: TaskStatus
  /** Null = the task's, like its model and effort. */
  agentCredentialId: string | null
  model: string | null
  effort: string | null
}

export interface Repo {
  fullName: string
  baseBranch: string
  branch: string
  path: string
  pullRequestUrl: string | null
}

export interface Sandbox {
  id: string
  provider: string
  credentialId: string
  status: 'STARTING' | 'RUNNING' | 'STOPPED' | 'TERMINATED' | 'ERROR'
  os: 'linux' | 'macos' | 'windows'
  lastError: string | null
  repos: Repo[]
  lastActiveAt: string
  purpose: 'snapshot' | 'warm' | null
  task?: { id: string; title: string } | null
}

export interface Task extends TaskSummary {
  sandboxCredentialId: string
  agentCredentialId: string
  model: string | null
  effort: string | null
  sandbox: Sandbox | null
  chats: TaskChat[]
  messages: TaskMessage[]
}

export interface Me {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
  onboardedAt: string | null
  heardFrom: string | null
}

export interface Settings {
  sandboxIdleMinutes: number
  sandboxDeleteDays: number
  prepareAhead: boolean
  defaults: {
    agentCredentialId: string | null
    model: string | null
    effort: string | null
    sandboxCredentialId: string | null
    size: string | null
  }
  limits: Record<'sandboxIdleMinutes' | 'sandboxDeleteDays', { min: number; max: number }>
  branchPrefix: string
}

export type CredentialKind = 'SANDBOX' | 'AGENT'

export interface Credential {
  id: string
  kind: CredentialKind
  provider: string
  label: string
  hint: string
  status: 'VALID' | 'INVALID'
  lastError: string | null
  limits?: AgentLimits | null
  models?: AgentModel[] | null
  commands?: AgentCommand[] | null
  modelsDiscovering?: boolean
}

export interface CredentialField {
  key: string
  label: string
  secret: boolean
  required: boolean
  placeholder?: string
  help?: string
  options?: { value: string; label: string; keysUrl?: string }[]
  long?: boolean
  showWhen?: { field: string; values: string[] }
}

export interface Connector {
  id: string
  name: string
  description: string
  website: string
  keysUrl: string
  fields: CredentialField[]
  /** Agents: signing in with a plan they have, in place of a key. */
  subscription?: { label: string; command: string; field: CredentialField }
}

export interface AgentInfo extends Connector {
  models: AgentModel[]
  commands?: AgentCommand[]
  efforts: string[]
  defaultEffort?: string
}

export interface SizeOption {
  id: string
  cpus: number
  memoryGB: number
  unavailable?: string
}

export type Os = 'linux' | 'macos' | 'windows'

export interface Sizes {
  sizes: SizeOption[]
  fixedSize?: { cpus: number; memoryGB: number }
  lockedPlatforms?: Partial<Record<Os, string>>
}

export interface ProviderInfo extends Connector, Sizes {
  platforms?: { os: Exclude<Os, 'linux'>; sizes?: string[]; fixedLabel?: string; note: string }[]
}

export interface Scripts {
  setup: string
  update: string
  start?: string
}

export interface Environment {
  id: string
  name: string
  repos: { fullName: string; baseBranch: string | null }[]
  setupScript: string
  updateScript: string
  startScript: string
  newBranchPerTask: boolean
  startDuringSetup: boolean
  repoScripts: Record<string, Scripts>
  envVarNames: string[]
  repoEnvVarNames: Record<string, string[]>
  snapshots: { provider: string; status: 'BUILDING' | 'READY' | 'FAILED'; upToDate: boolean; error: string | null; log: string | null }[]
}

export interface EnvVars {
  shared: Record<string, string>
  repos: Record<string, Record<string, string>>
}

export type Github =
  | { configured: false }
  | { configured: true; connected: false; connectUrl: string; installUrl: string }
  | {
      configured: true
      connected: true
      needsReconnect?: boolean
      account: { login: string }
      installations: {
        id: number
        account: string
        repositorySelection: 'all' | 'selected'
        settingsUrl: string
        repoCreation?: 'ready' | 'needs_approval' | 'unavailable'
      }[]
      connectUrl: string
      installUrl: string
    }

export interface GithubRepo {
  fullName: string
  private: boolean
  defaultBranch: string
}

export interface Billing {
  enabled: boolean
  licensed: boolean
  studentUntil: string | null
  price: { amount: number; currency: string } | null
  paidWith: 'tiun' | 'polar' | null
}

export interface FileEntry {
  name: string
  path: string
  type: 'dir' | 'file' | 'symlink'
  size: number
}

/** Git's two letters for a path: what's staged, then what isn't. */
export interface Change {
  status: string
  path: string
}

export interface Listing {
  path: string
  entries: FileEntry[]
  truncated: boolean
  changed: Change[]
}

export interface FileContent {
  path: string
  size: number
  kind: 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'binary'
  tooLarge: boolean
  content: string | null
  base64: string | null
}

export interface GitRepo {
  fullName: string
  /** Relative to where the files are listed from; "" when that's the repo. */
  folder: string
  branch: string
  upstream: string | null
  ahead: number
  behind: number
  branches: string[]
  remoteBranches: string[]
  tags: string[]
  stashes: string[]
  remotes: string[]
  inProgress: 'merge' | 'rebase' | null
  commits: { hash: string; short: string; subject: string; author: string; time: number; refs: string[] }[]
}

export interface SearchResult {
  files: { path: string; matches: { line: number; column: number; text: string; ranges: [number, number][] }[] }[]
  count: number
  truncated: boolean
}

/** A thread found by its title, or by a message in it. */
export interface ThreadHit {
  task: TaskSummary
  match: { chatId: string; messageId: string; snippet: string } | null
}
