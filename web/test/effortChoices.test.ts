import { describe, expect, test, vi } from 'vitest'

vi.mock('@/lib/api', () => ({ default: {} }))
const { effortChoices } = await import('../src/hooks/useProviders.ts')

/** An agent whose models each offer fewer efforts than the agent does. */
const agent = {
  efforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium',
  models: [
    { id: 'opus', label: 'Opus', efforts: ['high'], defaultEffort: 'high' },
    { id: 'haiku', label: 'Haiku', efforts: ['low', 'medium'], defaultEffort: 'low' },
  ],
} as never

describe('effortChoices', () => {
  test('a model offers its own efforts, not the agent’s', () => {
    expect(effortChoices(agent, 'opus').efforts).toEqual(['high'])
    expect(effortChoices(agent, 'haiku').efforts).toEqual(['low', 'medium'])
  })

  test('the default is the model’s, when it offers it', () => {
    expect(effortChoices(agent, 'opus').defaultEffort).toBe('high')
    expect(effortChoices(agent, 'haiku').defaultEffort).toBe('low')
  })

  test('an unset model gets the first model’s efforts', () => {
    expect(effortChoices(agent, '').efforts).toEqual(['high'])
    expect(effortChoices(agent, '').defaultEffort).toBe('high')
  })

  test('a model that lists no efforts falls back to the agent’s', () => {
    const plain = { ...agent, models: [{ id: 'plain', label: 'Plain' }] } as never
    expect(effortChoices(plain, 'plain').efforts).toEqual(['low', 'medium', 'high'])
  })
})
