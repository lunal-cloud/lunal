import { expect, test } from 'vitest'
import { prismaPoolConfig } from '../src/lib/prisma.js'

const dev = 'postgres://postgres:postgres@localhost:51218/template1?sslmode=disable'
const ipv4 = 'postgres://postgres:postgres@127.0.0.1:51218/template1?sslmode=disable'

test('prisma dev keeps one IPv4 connection regardless of how core is started', () => {
  expect(prismaPoolConfig(dev)).toEqual({ connectionString: ipv4, max: 1 })
  expect(prismaPoolConfig(ipv4)).toEqual({ connectionString: ipv4, max: 1 })
})

test.each([
  'postgres://postgres:postgres@localhost:55432/lunal',
  'postgres://dev@localhost:51218/template1',
  'postgres://postgres@db.internal:51218/template1',
  'postgresql://postgres@localhost/template1',
  'postgres://postgres@localhost:5432/template1',
  'postgres://postgres@127.0.0.1:6432/template1',
])('keeps the default pool and host for %s', (connectionString) => {
  expect(prismaPoolConfig(connectionString)).toEqual({ connectionString })
})

test('an explicit pool size takes precedence without changing the hostname rules', () => {
  const local = 'postgres://user@localhost:55432/lunal'
  expect(prismaPoolConfig(local, 20)).toEqual({ connectionString: local, max: 20 })
  expect(prismaPoolConfig(dev, 3)).toEqual({ connectionString: ipv4, max: 3 })
})
