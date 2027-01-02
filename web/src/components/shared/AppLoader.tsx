/*
 * Full-screen loading: the Lunal coin, turning on its vertical axis. A 3D
 * coin: two faces with a rim of dark slices between them, so it has thickness
 * edge-on. The rim is its own picture: a CSS filter per slice costs a texture each. `message` is for screen readers only.
 */

const THICKNESS = 14
const SLICES = Array.from({ length: THICKNESS + 1 }, (_, i) => i - THICKNESS / 2)
const layer = 'absolute inset-0 size-full select-none'

export default function AppLoader({ message = 'Loading…' }: { message?: string }) {
  return (
    <div role="status" aria-label={message} className="flex min-h-screen items-center justify-center [perspective:700px]">
      <div className="relative size-32 animate-coin-spin [transform-style:preserve-3d] motion-reduce:animate-none">
        {/* The rim: the coin's outline in darker metal, stacked through its thickness. */}
        {SLICES.map((z) => (
          <img
            key={z}
            src="/coin-rim.webp"
            alt=""
            draggable={false}
            className={layer}
            style={{ transform: `translateZ(${z}px) scale(0.985)` }}
          />
        ))}
        <Face src="/coin.webp" transform={`translateZ(${THICKNESS / 2 + 0.5}px)`} />
        <Face src="/coin-back.webp" transform={`rotateY(180deg) translateZ(${THICKNESS / 2 + 0.5}px)`} />
      </div>
    </div>
  )
}

const Face = ({ src, transform }: { src: string; transform: string }) => (
  <img
    src={src}
    alt=""
    width={128}
    height={128}
    draggable={false}
    className={`${layer} [backface-visibility:hidden]`}
    style={{ transform }}
  />
)
