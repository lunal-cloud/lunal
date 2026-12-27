import { expect, test } from 'vitest'
import { prismaPoolConfig } from '../src/lib/prisma-pool.js'

const dev = 'postgres://postgres:postgres@localhost:51218/template1?sslmode=disable'
const ipv4 = 'postgres://postgres:postgres@127.0.0.1:51218/template1?sslmode=disable'

test('prisma dev keeps one IPv4 connection regardless of how core is started', () => {
  expect(prismaPoolConfig(dev)).toEqual({ connectionString: ipv4, max: 1 })
  expect(prismaPoolConfig(ipv4)).toEqual({ connectionString: ipv4, max: 1 })
  expect(prismaPoolConfig('postgresql://postgres:postgres@LOCALHOST:51218/template1')).toEqual({
    connectionString: 'postgresql://postgres:postgres@127.0.0.1:51218/template1',
    max: 1,
  })
  expect(prismaPoolConfig(dev + '&schema=custom')).toEqual({ connectionString: ipv4 + '&schema=custom', max: 1 })
})

test.each([
  'postgres://postgres:postgres@localhost:55432/lunal',
  'postgres://dev@localhost:51218/template1',
  'postgres://postgres@db.internal:51218/template1',
  'postgresql://postgres@localhost/template1',
  'postgres://postgres@localhost:5432/template1',
  'postgres://postgres@127.0.0.1:6432/template1',
  'postgres://postgres:postgres@localhost:5432/template1',
  'postgres://postgres:postgres@127.0.0.1:6432/template1',
  'postgres://postgres@localhost:51218/template1',
  'postgres://postgres:pass@localhost:123@localhost:51218/template1',
  'postgres://postgres:postgres@localhost:51218/template1?sslmode=verify-full',
  'postgres://postgres:postgres@localhost:51218/template1?ssl=true',
  dev + '&sslmode=require',
  dev + '&host=external.example',
  dev + '&user=app',
  dev + '&port=5432',
  'custom://postgres:postgres@localhost:51218/template1',
  'invalid',
])('keeps the default pool and host for %s', (connectionString) => {
  expect(prismaPoolConfig(connectionString)).toEqual({ connectionString })
  expect(prismaPoolConfig(connectionString, 4)).toEqual({ connectionString, max: 4 })
})

test('an explicit pool size takes precedence without changing the hostname rules', () => {
  const local = 'postgres://user@localhost:55432/lunal'
  expect(prismaPoolConfig(local, 20)).toEqual({ connectionString: local, max: 20 })
  expect(prismaPoolConfig(dev, 3)).toEqual({ connectionString: ipv4, max: 3 })
})
