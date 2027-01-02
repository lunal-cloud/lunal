// Match the local server in scripts/lib/prisma-dev.mjs. Docker and TLS
// tunnels also use localhost on a high port, often with the postgres user.
const prismaDevUrl = (databaseUrl: string) => {
  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    return
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return
  if (url.hostname.toLowerCase() !== 'localhost' && url.hostname !== '127.0.0.1') return
  if (!url.port || url.port === '5432' || url.port === '6432') return
  if (url.pathname !== '/template1' || url.username !== 'postgres' || url.password !== 'postgres') return
  // pg can take credentials, the destination and TLS settings from the query.
  for (const [key, value] of url.searchParams) {
    if (key === 'sslmode' && value === 'disable') continue
    if (key.startsWith('ssl') || ['host', 'port', 'user', 'password'].includes(key)) return
  }
  return url
}

export const prismaPoolConfig = (databaseUrl: string, poolMax?: number) => {
  const dev = prismaDevUrl(databaseUrl)
  // The local server listens on IPv4 and accepts just one connection.
  if (dev) dev.hostname = '127.0.0.1'
  const max = poolMax ?? (dev ? 1 : undefined)
  return { connectionString: dev?.href ?? databaseUrl, ...(max !== undefined && { max }) }
}
