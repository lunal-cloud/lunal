import { PrismaPg } from '@prisma/adapter-pg'
import { env } from '../config/env.js'
import { PrismaClient } from '../generated/prisma/client.js'
import { prismaPoolConfig } from './prisma-pool.js'

const adapter = new PrismaPg(prismaPoolConfig(env.DATABASE_URL, env.DATABASE_POOL_MAX))

export const prisma = new PrismaClient({ adapter })
