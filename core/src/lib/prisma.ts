import { PrismaPg } from '@prisma/adapter-pg'
import { env } from '../config/env.js'
import { PrismaClient } from '../generated/prisma/client.js'

// The local database from scripts/lib/prisma-dev.mjs uses template1 and only
// accepts one connection, even when core runs in production mode. A high
// port alone is common for Docker too.
const isPrismaDevUrl = (databaseUrl: string): boolean => {
  try {
    const parsed = new URL(databaseUrl)
    if (parsed.hostname.toLowerCase() !== 'localhost' && parsed.hostname !== '127.0.0.1') return false
    return (
      parsed.pathname === '/template1' &&
      parsed.username === 'postgres' &&
      parsed.port !== '' &&
      parsed.port !== '5432' &&
      parsed.port !== '6432'
    )
  } catch {
    return false
  }
}

export const prismaPoolConfig = (databaseUrl: string, poolMax?: number) => {
  const prismaDev = isPrismaDevUrl(databaseUrl)
  // `prisma dev` listens on 127.0.0.1 only; "localhost" tries ::1 first and can
  // self-connect on ephemeral ports, hanging every query.
  const connectionString = prismaDev ? databaseUrl.replace(/@localhost(?=[:/])/i, '@127.0.0.1') : databaseUrl
  const max = poolMax ?? (prismaDev ? 1 : undefined)
  return { connectionString, ...(max !== undefined && { max }) }
}

const adapter = new PrismaPg(prismaPoolConfig(env.DATABASE_URL, env.DATABASE_POOL_MAX))

export const prisma = new PrismaClient({ adapter })
