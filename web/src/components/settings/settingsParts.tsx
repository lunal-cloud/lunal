import { useEffect, useRef, useState } from 'react'
import { IconImage } from '@/icons'
import Button from '@/components/ui/Button'
import ChipSelect from '@/components/tasks/ChipSelect'
import { effortLabel } from '@/components/tasks/options'
import { rowClass, rowsClass, rowTextClass, SettingsSection } from '@/components/settings/SettingsFrame'
import Segmented from '@/components/ui/Segmented'
import { cx } from '@/components/ui/cx'
import PhoneText from '@/components/ui/PhoneText'
import { fieldClass } from '@/components/ui/classes'
import {
  effortChoices,
  machineLabel,
  resolveModel,
  useAgentCatalog,
  useCredentialSizes,
  useCredentials,
  useProviderCatalog,
  withKeyModels,
} from '@/hooks/useProviders'
import SizeTag from '@/components/tasks/SizeTag'
import { useBackgroundImage, useRemoveBackground, useSettings, useUploadBackground, type Settings } from '@/hooks/useSettings'
import { apiErrorMessage } from '@/lib/apiError'
import type { SettingsDraft } from '@/lib/settingsDraft'
import { toast } from '@/lib/toast'
import SwatchPicker from '@/components/settings/SwatchPicker'
import { DOT_COLORS, setBackground, useBackground, type BackgroundStyle } from '@/lib/background'

export type SettingKey = 'sandboxIdleMinutes' | 'sandboxDeleteDays'

/** Part of a settings page: what it shows, what's saved, and where its changes go until they are. */
interface SettingsPartProps {
  settings: Settings
  saved: Settings
  onChange: (changes: SettingsDraft) => void
}

interface DurationSettingProps extends SettingsPartProps {
  setting: SettingKey
  unit: string
  presets: number[]
  title: string
  description: React.ReactNode
}

/** What new tasks start with; the menu in the task box changes it per task. */
/** The new task page's background, and its dots' color. */
export function BackgroundSettings() {
  const background = useBackground()
  const settings = useSettings().data
  const uploads = settings?.uploadsEnabled ?? false
  return (
    <>
      <div className={rowClass}>
        <div className={rowTextClass}>
          <h3 className="text-sm font-medium tracking-[-0.01em]">Background</h3>
          <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
            <PhoneText phone="What’s behind the new task box.">
              Behind the new task box: a field of dots that answers your cursor, snow with a Santa to drop down the chimney,{' '}
              {uploads ? 'a picture of your own, ' : ''}or nothing.
            </PhoneText>
          </p>
        </div>
        <Segmented<BackgroundStyle>
          label="Background"
          fill
          value={background.style}
          onChange={(style) => setBackground({ style })}
          options={[
            { value: 'dots', label: 'Dots' },
            { value: 'christmas', label: 'Christmas' },
            ...(uploads ? [{ value: 'image' as const, label: 'Picture' }] : []),
            { value: 'plain', label: 'Plain' },
          ]}
        />
      </div>
      {background.style === 'image' && uploads && <PictureSetting id={settings?.backgroundImage ?? null} />}
      {background.style === 'dots' && (
        <div className={rowClass}>
          <div className={rowTextClass}>
            <h3 className="text-sm font-medium tracking-[-0.01em]">Dot color</h3>
            <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">Pick one, or any color you like.</p>
          </div>
          <SwatchPicker label="Dot color" colors={DOT_COLORS} value={background.color} onChange={(color) => setBackground({ color })} />
        </div>
      )}
    </>
  )
}

/** Your picture for the new task page: upload, replace or remove it. */
function PictureSetting({ id }: { id: string | null }) {
  const input = useRef<HTMLInputElement>(null)
  const upload = useUploadBackground()
  const remove = useRemoveBackground()
  const picture = useBackgroundImage(id)
  const pick = (file: File | undefined) => {
    if (!file) return
    if (file.size > 20 * 1024 * 1024) return toast.error('That picture is too big', { description: 'Pick one under 20 MB.' })
    upload.mutate(file, {
      onSuccess: () => toast.success('Picture saved'),
      onError: (error) => toast.error("Couldn't upload the picture", { description: apiErrorMessage(error) }),
    })
  }
  return (
    <div className={rowClass}>
      <div className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-wash text-fg-faint">
        {picture.data ? <img src={picture.data} alt="" className="size-full object-cover" /> : <IconImage className="size-5" />}
      </div>
      <div className={rowTextClass}>
        <h3 className="text-sm font-medium tracking-[-0.01em]">Picture</h3>
        <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">PNG, JPEG or WebP. Big ones are shrunk to fit a screen.</p>
      </div>
      {/* Together, so on a phone they wrap as one. */}
      <div className="flex items-center gap-2">
        {id && (
          <Button
            size="sm"
            variant="ghost"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(undefined, {
                onError: (error) => toast.error("Couldn't remove the picture", { description: apiErrorMessage(error) }),
              })
            }
          >
            Remove
          </Button>
        )}
        <Button size="sm" loading={upload.isPending} onClick={() => input.current?.click()}>
          {id ? 'Replace' : 'Upload'}
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(event) => {
          pick(event.target.files?.[0])
          event.target.value = ''
        }}
      />
    </div>
  )
}

export function TaskDefaults({ settings, saved, onChange }: SettingsPartProps) {
  const credentials = useCredentials()
  const agents = useAgentCatalog()
  const keys = (credentials.data ?? []).filter((c) => c.kind === 'AGENT' && c.status === 'VALID')
  const key = keys.find((k) => k.id === settings.defaults.agentCredentialId) ?? keys[0]
  // With the models listed for that key, like the task box.
  const agent = withKeyModels(
    agents.data?.find((a) => a.id === key?.provider),
    key,
  )
  const savedModel = resolveModel(agent, settings.defaults.model ?? '')
  const model = agent?.models.some((m) => m.id === savedModel) ? savedModel : resolveModel(agent, '')
  // The efforts of the model picked, not the agent's: a model can offer fewer (or more).
  const { efforts, defaultEffort } = effortChoices(agent, model)
  const effort = efforts.includes(settings.defaults.effort ?? '') ? settings.defaults.effort! : defaultEffort

  // The sandbox key, and the sizes it can start (those past its account's limits left out).
  const providers = useProviderCatalog()
  const sandboxKeys = (credentials.data ?? []).filter((c) => c.kind === 'SANDBOX' && c.status === 'VALID')
  const sandboxKey = sandboxKeys.find((k) => k.id === settings.defaults.sandboxCredentialId) ?? sandboxKeys[0]
  const keySizes = useCredentialSizes(sandboxKey?.id ?? '')
  const sizes = (keySizes.data?.sizes ?? []).filter((s) => !s.unavailable)
  // Unset: the smallest this key can run (1 CPU / 4 GB).
  const size = sizes.find((s) => s.id === settings.defaults.size)?.id ?? sizes[0]?.id ?? ''

  // Arriving from "Change defaults" scrolls here.
  useEffect(() => {
    if (location.hash === '#defaults') document.getElementById('defaults')?.scrollIntoView({ block: 'center' })
  }, [])

  const change = (defaults: SettingsDraft['defaults']) => onChange({ defaults })
  // What the menus show for what's saved (unset, a fallback): picking that again is no change.
  const was = saved.defaults
  const wasKey = keys.find((k) => k.id === was.agentCredentialId) ?? keys[0]
  const wasSandboxKey = sandboxKeys.find((k) => k.id === was.sandboxCredentialId) ?? sandboxKeys[0]
  const pickKey = (id: string) =>
    change(
      id === wasKey?.id
        ? { agentCredentialId: was.agentCredentialId, model: was.model, effort: was.effort }
        : { agentCredentialId: id, model: null, effort: null },
    )
  const pickModel = (next: string) => {
    const id = resolveModel(agent, was.model ?? '')
    const shown = agent?.models.some((m) => m.id === id) ? id : resolveModel(agent, '')
    change({ model: key?.id === wasKey?.id && next === shown ? was.model : next })
  }
  const pickEffort = (next: string) => {
    const shown = efforts.includes(was.effort ?? '') ? was.effort : defaultEffort
    change({ effort: key?.id === wasKey?.id && next === shown ? was.effort : next })
  }
  const pickSandbox = (id: string) =>
    change(
      id === wasSandboxKey?.id ? { sandboxCredentialId: was.sandboxCredentialId, size: was.size } : { sandboxCredentialId: id, size: null },
    )
  const pickSize = (next: Settings['defaults']['size']) => {
    const shown = sizes.find((s) => s.id === was.size)?.id ?? sizes[0]?.id
    change({ size: sandboxKey?.id === wasSandboxKey?.id && next === shown ? was.size : next })
  }

  /** `phone`: its line in a few words, so on a phone every menu stays on the right of its row. */
  const row = (title: string, description: string, phone: string, control: React.ReactNode) => (
    <div className={cx(rowClass, 'max-sm:flex-nowrap')}>
      <div className={cx(rowTextClass, 'max-sm:min-w-24')}>
        <h3 className="text-sm font-medium tracking-[-0.01em]">{title}</h3>
        <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
          <PhoneText phone={phone}>{description}</PhoneText>
        </p>
      </div>
      {control}
    </div>
  )

  return (
    <SettingsSection
      id="defaults"
      title="New tasks"
      description={
        <PhoneText phone="What a task starts with.">
          What a task starts with. Change it for one task from the menu in the task box.
        </PhoneText>
      }
    >
      <div className={rowsClass}>
        {!key || !agent ? (
          <p className="py-5 text-[13px] text-fg-subtle">Add a coding agent to set these.</p>
        ) : (
          <>
            {row(
              'Harness',
              'The coding agent, and which of its keys.',
              'The coding agent.',
              <ChipSelect
                label="Harness"
                value={key.id}
                onChange={pickKey}
                menuWidth="w-64"
                options={keys.map((k) => ({
                  value: k.id,
                  label: agents.data?.find((a) => a.id === k.provider)?.name ?? k.provider,
                  hint: k.label,
                }))}
              />,
            )}
            {agent.models.length > 0 &&
              row(
                'Model',
                'Bigger models are better at hard problems, smaller ones are faster.',
                'Smaller ones are faster.',
                <ChipSelect
                  label="Model"
                  value={model}
                  onChange={pickModel}
                  menuWidth="w-48"
                  options={agent.models.map((m) => ({ value: m.id, label: m.label }))}
                />,
              )}
            {efforts.length > 0 &&
              row(
                'Effort',
                'How long the agent thinks before it acts. Higher is slower and uses more tokens.',
                'Higher is slower.',
                <ChipSelect
                  label="Effort"
                  value={effort}
                  onChange={pickEffort}
                  menuWidth="w-44"
                  options={efforts.map((level) => ({ value: level, label: effortLabel(level) }))}
                />,
              )}
          </>
        )}
        {sandboxKey ? (
          <>
            {row(
              'Sandbox',
              'The sandbox provider, and which of its keys.',
              'Where tasks run.',
              <ChipSelect
                label="Sandbox"
                value={sandboxKey.id}
                onChange={pickSandbox}
                menuWidth="w-64"
                options={sandboxKeys.map((k) => ({
                  value: k.id,
                  label: providers.data?.find((p) => p.id === k.provider)?.name ?? k.provider,
                  hint: k.label,
                }))}
              />,
            )}
            {sizes.length > 0 &&
              row(
                'Machine size',
                'CPU and memory for each task’s sandbox. Sizes your account can’t run aren’t listed.',
                'CPU and memory.',
                <ChipSelect
                  label="Machine size"
                  value={size}
                  onChange={pickSize}
                  menuWidth="w-48"
                  options={sizes.map((s) => ({ value: s.id, label: machineLabel(s), icon: <SizeTag size={s.id} /> }))}
                />,
              )}
          </>
        ) : (
          <p className="py-5 text-[13px] text-fg-subtle">Add a sandbox provider to pick the default sandbox.</p>
        )}
      </div>
    </SettingsSection>
  )
}

/** How work branches are named: a prefix, then words from the task's first message. */
export function BranchSettings({ settings, onChange }: Omit<SettingsPartProps, 'saved'>) {
  const trimmed = settings.branchPrefix.trim()
  const shown = trimmed && !/[/_-]$/.test(trimmed) ? `${trimmed}/` : trimmed

  return (
    <SettingsSection
      id="branches"
      title="Branches"
      description={
        <PhoneText phone="For environments with a branch per task.">For environments that use their own branch per task.</PhoneText>
      }
    >
      <div className={rowsClass}>
        <div className={rowClass}>
          <div className={rowTextClass}>
            <h3 className="text-sm font-medium tracking-[-0.01em]">Branch prefix</h3>
            <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
              <PhoneText phone="Before each branch’s name.">
                Before the name, as in <code className="font-mono text-[12.5px] text-foreground">{shown}add-search-a1b2c3</code>. Leave it
                empty for none.
              </PhoneText>
            </p>
          </div>
          <input
            value={settings.branchPrefix}
            maxLength={40}
            spellCheck={false}
            placeholder="No prefix"
            aria-label="Branch prefix"
            onChange={(event) => onChange({ branchPrefix: event.target.value })}
            className={fieldClass('sm', 'font-mono text-[12.5px] sm:w-36')}
          />
        </div>
      </div>
    </SettingsSection>
  )
}

export function DurationSetting({ settings, saved, onChange, setting, unit, presets, title, description }: DurationSettingProps) {
  const current = settings[setting]
  const limits = saved.limits[setting]
  /** The field's text while it's typed in; null = the value. */
  const [typed, setTyped] = useState<string | null>(null)
  const suffix = unit === 'min' ? 'm' : 'd'
  const isPreset = presets.includes(current)
  const valid = (text: string) => {
    const value = Number(text)
    return Number.isInteger(value) && value >= limits.min && value <= limits.max
  }

  return (
    <div className="flex flex-col gap-3 py-4">
      <div>
        <h3 className="text-sm font-medium tracking-[-0.01em]">{title}</h3>
        <p className="mt-0.5 max-w-xl text-[13px] leading-5 text-fg-muted">{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={title}
          fill
          value={isPreset ? String(current) : ''}
          onChange={(value) => onChange({ [setting]: Number(value) })}
          options={presets.map((preset) => ({ value: String(preset), label: `${preset}${suffix}` }))}
          className="tabular-nums"
        />
        <label className="flex items-center gap-2 text-[13px] text-fg-muted">
          <span className="text-fg-faint">or</span>
          <input
            type="number"
            min={limits.min}
            max={limits.max}
            value={typed ?? String(current)}
            // Not a value it can have (or not yet): as saved, so a save never sends half a number.
            onChange={(event) => {
              setTyped(event.target.value)
              onChange({ [setting]: valid(event.target.value) ? Number(event.target.value) : saved[setting] })
            }}
            onBlur={() => {
              if (typed !== null && !valid(typed)) toast.error(`Pick ${limits.min} to ${limits.max} ${unit}`)
              setTyped(null)
            }}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
            aria-label={`${title}, in ${unit}`}
            className={fieldClass('sm', `w-16 text-center tabular-nums ${isPreset ? '' : 'shadow-control-focus'}`)}
          />
          {unit}
        </label>
      </div>
    </div>
  )
}
