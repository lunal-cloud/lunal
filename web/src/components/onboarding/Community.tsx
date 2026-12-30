import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { IconType } from 'react-icons'
import { FaDiscord, FaFacebook, FaGithub, FaInstagram, FaLinkedin, FaRegStar, FaStar, FaUserGroup, FaXTwitter } from 'react-icons/fa6'
import { buttonClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'

const REPO = 'lunal-cloud/lunal'
const INVITE = '3jJSy3HWX9'

const FOLLOW: { name: string; href: string; Icon: IconType; color: string }[] = [
  { name: 'X (Twitter)', href: 'https://x.com/uselunal', Icon: FaXTwitter, color: 'text-foreground' },
  { name: 'LinkedIn', href: 'https://www.linkedin.com/company/uselunal/', Icon: FaLinkedin, color: 'text-[#0a66c2]' },
  { name: 'Instagram', href: 'https://www.instagram.com/uselunal', Icon: FaInstagram, color: 'text-[#e4405f]' },
  { name: 'Facebook', href: 'https://www.facebook.com/profile.php?id=61597937787655', Icon: FaFacebook, color: 'text-[#1877f2]' },
]

const NEW_TAB = { target: '_blank', rel: 'noreferrer' }

/** A number from a public API (no sign-in, nothing sent), or undefined: the tile then just goes without it. */
function useCount(url: string, field: string) {
  return useQuery({
    queryKey: ['community', url],
    queryFn: async () => {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${response.status}`)
      const count = ((await response.json()) as Record<string, unknown>)[field]
      return typeof count === 'number' ? count : null
    },
    staleTime: 60 * 60 * 1000,
    retry: false,
  }).data
}

/** Onboarding's last step: GitHub and Discord as tiles, and where else to follow Lunal. None of it is needed to finish. */
export default function Community() {
  const stars = useCount(`https://api.github.com/repos/${REPO}`, 'stargazers_count')
  const members = useCount(`https://discord.com/api/v10/invites/${INVITE}?with_counts=true`, 'approximate_member_count')
  const [starred, setStarred] = useState(false)

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <Tile
          href={`https://github.com/${REPO}`}
          onClick={() => setStarred(true)}
          mark={<FaGithub className="size-5" />}
          count={stars}
          unit="stars"
          // An outline that turns gold under the cursor, and stays gold once opened.
          countIcon={
            <span className="relative size-3.5 transition-transform duration-200 group-hover:scale-110 group-hover:-rotate-12 motion-reduce:transform-none">
              <FaRegStar className="absolute inset-0 size-3.5" />
              <FaStar
                className={cx(
                  'absolute inset-0 size-3.5 text-[#e3b341] transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100',
                  !starred && 'opacity-0',
                )}
              />
            </span>
          }
          title={starred ? 'Thanks for the support!' : 'Star on GitHub'}
          line="Help more people find Lunal."
        />
        <Tile
          href={`https://discord.gg/${INVITE}`}
          mark={<FaDiscord className="size-5 text-[#5865f2]" />}
          count={members}
          unit="members"
          countIcon={<FaUserGroup className="size-3.5" />}
          title="Join the Discord"
          line="Get help and share ideas."
        />
      </div>

      {/* The rest, on one quiet row, as tall as the agents' "more" row. */}
      <div className="flex h-11 items-center justify-between rounded-xl bg-surface pr-2 pl-4 shadow-hairline">
        <span className="text-[13px] text-fg-muted">Follow Lunal</span>
        <span className="flex items-center gap-1">
          {FOLLOW.map(({ name, href, Icon, color }) => (
            <a
              key={name}
              href={href}
              {...NEW_TAB}
              title={name}
              aria-label={`Lunal on ${name}`}
              className={buttonClass({ variant: 'ghost', size: 'sm', iconOnly: true })}
            >
              <Icon className={color} aria-hidden />
            </a>
          ))}
        </span>
      </div>
    </div>
  )
}

function Tile({
  href,
  onClick,
  mark,
  count,
  unit,
  countIcon,
  title,
  line,
}: {
  href: string
  onClick?: () => void
  mark: React.ReactNode
  count: number | null | undefined
  unit: string
  countIcon: React.ReactNode
  title: string
  line: string
}) {
  return (
    <a
      href={href}
      {...NEW_TAB}
      onClick={onClick}
      className="group flex flex-col rounded-xl bg-surface p-4 shadow-hairline transition-colors duration-150 hover:bg-surface-hover"
    >
      <span className="flex items-start justify-between" aria-hidden>
        <span className="grid size-10 place-items-center rounded-xl bg-wash">{mark}</span>
        {/* Fades in when it's known; its room is there from the start. */}
        <span
          className={cx(
            'flex h-6 items-center gap-1.5 rounded-full bg-wash px-2 text-[12px] font-medium text-fg-muted tabular-nums transition-opacity duration-300',
            typeof count !== 'number' && 'opacity-0',
          )}
        >
          {countIcon}
          {count?.toLocaleString('en-US')}
        </span>
      </span>
      <span className="mt-4 text-[13.5px] leading-5 font-medium">{title}</span>
      <span className="text-[12.5px] leading-[18px] text-fg-muted">{line}</span>
      {typeof count === 'number' && (
        <span className="sr-only">
          {count} {unit}
        </span>
      )}
    </a>
  )
}
