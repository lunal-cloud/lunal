import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { alertUser, inputAlerts, watchAlerts } from '../src/services/user-alerts.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test('alerts reach only their own user, until they stop listening', () => {
  const mine = vi.fn()
  const theirs = vi.fn()
  const stop = watchAlerts('me', mine)
  watchAlerts('them', theirs)
  const alert = { kind: 'done', taskId: 't', chatId: 'c' } as const
  alertUser('me', alert)
  stop()
  alertUser('me', alert)
  expect(mine).toHaveBeenCalledExactlyOnceWith(alert)
  expect(theirs).not.toHaveBeenCalled()
})

test('requests that come together alert once', () => {
  const tell = vi.fn()
  const input = inputAlerts(() => true, tell)
  input.opened()
  input.opened()
  vi.advanceTimersByTime(1000)
  expect(tell).toHaveBeenCalledOnce()
})

test('a request settled at once needs nobody', () => {
  const tell = vi.fn()
  let waiting = true
  inputAlerts(() => waiting, tell).opened()
  waiting = false
  vi.advanceTimersByTime(1000)
  expect(tell).not.toHaveBeenCalled()
})

test('the next question right after an answer is quiet, a later one is not', () => {
  const tell = vi.fn()
  const input = inputAlerts(() => true, tell)
  input.answered()
  input.opened()
  vi.advanceTimersByTime(2000)
  expect(tell).not.toHaveBeenCalled()
  input.opened()
  vi.advanceTimersByTime(1000)
  expect(tell).toHaveBeenCalledOnce()
})
