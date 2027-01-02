import type { CaptureResult } from 'posthog-js'
import { expect, test } from 'vitest'
import { cleanEvent, cleanPath, cleanVisit } from '../src/lib/analytics'

test('ids are taken out of addresses, and pages keep their names', () => {
  expect(cleanPath('/tasks/cmya0k2zu0005')).toBe('/tasks/:id')
  expect(cleanPath('/settings/environments/env_123')).toBe('/settings/environments/:id')
  expect(cleanPath('/tasks/new')).toBe('/tasks/new')
  expect(cleanPath('/environments/new')).toBe('/environments/new')
  expect(cleanPath('/tasks/newer-id')).toBe('/tasks/:id')
  expect(cleanPath('/settings/plan')).toBe('/settings/plan')
})

test('no query, hash or title leaves the browser, wherever the library puts it', () => {
  const sent = cleanEvent({
    uuid: 'u',
    event: '$pageview',
    properties: {
      $current_url: 'https://app.lunal.cloud/github/callback?code=SECRET&state=SECRET#SECRET',
      $session_entry_url: 'https://app.lunal.cloud/tasks/SECRET?x=SECRET',
      $prev_pageview_pathname: '/tasks/SECRET',
      $pathname: '/environments/SECRET',
      $referrer: 'https://github.com/login?code=SECRET',
      title: 'SECRET',
      gclid: 'SECRET',
      $initial_fbclid: 'SECRET',
      li_fat_id: 'SECRET',
      mc_cid: 'SECRET',
      $screen_width: 1440,
      utm_source: 'x',
    },
    $set_once: { $initial_current_url: 'https://app.lunal.cloud/auth?redirect_url=SECRET' },
  } as unknown as CaptureResult)
  expect(JSON.stringify(sent)).not.toContain('SECRET')
  expect(sent!.properties).toMatchObject({
    $current_url: 'https://app.lunal.cloud/github/callback',
    $pathname: '/environments/:id',
    $referrer: 'https://github.com/login',
    $screen_width: 1440,
    utm_source: 'x',
  })
})

test('ad networks’ click ids are left out, and campaign names are kept', () => {
  // Every one the library reads from the address (its list, less utm_*).
  const ids =
    'gad_source mc_cid gclid gclsrc dclid gbraid wbraid fbclid msclkid twclid li_fat_id igshid ttclid rdt_cid epik qclid sccid oppref bfcid irclid _kx'
  const properties = Object.fromEntries(
    [...ids.split(' ').flatMap((id) => [id, `$initial_${id}`]), 'utm_campaign'].map((key) => [key, 'x']),
  )
  expect(cleanEvent({ uuid: 'u', event: '$pageview', properties } as unknown as CaptureResult)!.properties).toEqual({ utm_campaign: 'x' })
})

test('anything that isn’t a visit is dropped', () => {
  for (const event of ['$autocapture', '$snapshot', '$exception', '$identify', 'custom'])
    expect(cleanEvent({ uuid: 'u', event, properties: {} } as unknown as CaptureResult)).toBeNull()
})

test('Umami gets the page without ids or the query, and keeps campaign tags', () => {
  expect(
    cleanVisit('https://app.lunal.cloud/github/callback?code=SECRET&utm_source=x#SECRET', 'https://github.com/login?code=SECRET'),
  ).toEqual({
    url: '/github/callback?utm_source=x',
    referrer: 'https://github.com/login',
  })
  expect(cleanVisit('https://app.lunal.cloud/tasks/SECRET?x=SECRET', '')).toEqual({ url: '/tasks/:id', referrer: '' })
  expect(cleanVisit('https://app.lunal.cloud/', 'https://app.lunal.cloud/tasks/SECRET').referrer).toBe('https://app.lunal.cloud/tasks/:id')
})
