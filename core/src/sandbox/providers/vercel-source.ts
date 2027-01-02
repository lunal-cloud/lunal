// The shared GHCR image is for other providers. Older clients and saved
// environments can still send it explicitly, with a tag, digest, or both.
export const DEFAULT_RUNTIME = 'node24'
const sharedImage = /^ghcr\.io\/rinkitadhana\/lunal\/sandbox(?:[:@]|$)/i

/** Where Vercel runs sandboxes, its default first (vercel.com/docs/sandbox/concepts/regions). */
export const VERCEL_REGIONS = [
  { value: 'iad1', label: 'US East (Washington, D.C.)' },
  { value: 'cle1', label: 'US East (Cleveland)' },
  { value: 'pdx1', label: 'US West (Portland)' },
  { value: 'sfo1', label: 'US West (San Francisco)' },
  { value: 'yul1', label: 'Canada (Montréal)' },
  { value: 'gru1', label: 'Brazil (São Paulo)' },
  { value: 'dub1', label: 'Europe (Dublin)' },
  { value: 'lhr1', label: 'Europe (London)' },
  { value: 'cdg1', label: 'Europe (Paris)' },
  { value: 'fra1', label: 'Europe (Frankfurt)' },
  { value: 'arn1', label: 'Europe (Stockholm)' },
  { value: 'cpt1', label: 'Africa (Cape Town)' },
  { value: 'bom1', label: 'Asia (Mumbai)' },
  { value: 'sin1', label: 'Asia (Singapore)' },
  { value: 'hkg1', label: 'Asia (Hong Kong)' },
  { value: 'icn1', label: 'Asia (Seoul)' },
  { value: 'hnd1', label: 'Asia (Tokyo)' },
  { value: 'kix1', label: 'Asia (Osaka)' },
  { value: 'syd1', label: 'Australia (Sydney)' },
]

/** Where to start a sandbox: the region picked, or for one from a snapshot, a region that has it (they can't be moved). */
export const vercelRegion = (picked: string | undefined, snapshotRegions?: string[]) =>
  snapshotRegions?.length && !(picked && snapshotRegions.includes(picked)) ? snapshotRegions[0] : picked || undefined

// @vercel/sandbox 5 dropped runtimes for images. Saved environments still name the
// old runtimes, so map them to Vercel's managed images (it has no Python 3.13).
const RUNTIME_IMAGES: Record<string, string> = {
  node22: 'vercel/sandbox/node:22',
  node24: 'vercel/sandbox/node:24',
  node26: 'vercel/sandbox/node:26',
  'python3.13': 'vercel/sandbox/python:3.14',
  'python3.14': 'vercel/sandbox/python:3.14',
}

/** What to start a sandbox from, and the template to record for it (a runtime name where there is one). */
export function vercelSource(template?: string, snapshot?: string) {
  if (snapshot) return { params: { source: { type: 'snapshot' as const, snapshotId: snapshot } }, template: undefined }
  const value = template?.trim()
  const runtime = !value || sharedImage.test(value) ? DEFAULT_RUNTIME : value
  return { params: { image: RUNTIME_IMAGES[runtime] ?? runtime }, template: runtime }
}
