import { cx } from '@/components/ui/cx'
import { useEditorSettings } from '@/lib/editorState'

/** Code-shaped lines, in characters: the indent, then a length per word. Empty is a blank line. */
const LINES: number[][] = [
  [0, 6, 6, 4, 20],
  [0, 6, 1, 4, 9, 11, 10, 1, 4, 26],
  [0, 6, 1, 14, 1, 4, 22],
  [],
  [0, 2, 3, 8, 7, 5, 2, 3, 6, 3, 7],
  [0, 2, 4, 1, 4, 4, 2, 3, 3, 6],
  [0, 5, 7, 1, 27],
  [0, 5, 5, 1, 27],
  [0, 5, 6, 1, 1, 18],
  [2, 9, 12],
  [2, 5, 2],
  [2, 6, 10, 1],
  [4, 5, 1, 8, 1, 1, 3, 16],
  [4, 2, 9, 3, 10, 16],
  [4, 2, 9, 3, 11, 17],
  [4, 6, 3, 14, 1, 8, 1, 14, 11, 1],
  [2, 2],
  [0, 2],
  [],
  [0, 2, 2, 4, 6, 2, 30],
  [0, 5, 6, 1, 10],
  [2, 1],
  [4, 7],
  [4, 5],
  [4, 6, 12, 1, 14, 2, 5, 9],
  [2, 2],
  [2, 1, 7, 10, 7, 9, 2],
  [0, 1],
  [0, 3, 7, 6, 1, 4, 1, 4],
  [0, 4, 19, 6, 2, 7, 1, 6],
  [0, 3, 1],
  [2, 3, 5, 30, 1, 4, 1, 4],
  [2, 3, 5, 7, 1, 4],
  [2, 5, 5, 1, 10, 1, 6],
  [2, 5, 6, 2, 6, 3, 4, 2, 10, 1, 6, 1],
  [4, 4, 1, 5, 12, 2, 5, 9, 1],
  [6, 4, 1, 5],
  [6, 6, 4],
  [4, 2],
  [4, 5, 14],
  [2, 1],
  [],
  [2, 15, 5, 3, 6, 5, 7],
  [2, 5, 4, 1, 5, 16],
  [0, 1, 7, 1],
  [2, 13],
  [0, 1],
  [],
]
/** Enough for a tall window; what doesn't fit is cut off, as in the editor. */
const SHOWN = [...LINES, ...LINES]

// A clear gray in every theme, as in ui/Skeleton.
const BAR = 'bg-[color-mix(in_srgb,var(--foreground)_14%,transparent)]'

/**
 * Where a file will be, while it loads: Monaco's own layout (lib/monaco), so the code lands
 * where the bars were. 20px lines 8px from the top, the numbers ending at 39px and the code
 * at 65px, in the editor's font, and the minimap if it's on. `split` is a diff, side by side
 * when it's wide enough for that.
 */
export default function CodeSkeleton({ split }: { split?: boolean }) {
  const settings = useEditorSettings()
  return (
    <div className="@container size-full overflow-hidden" aria-busy aria-label="Loading file">
      <div className="flex size-full">
        {split && (
          <div className="hidden w-[calc(50%-35px)] shrink-0 overflow-hidden border-r border-border @min-[900px]:mr-[35px] @min-[900px]:block">
            <Code fontSize={settings.fontSize} className="[--code:69px] [--numbers:59px]" />
          </div>
        )}
        <div className="min-w-0 flex-1 overflow-hidden">
          <Code
            fontSize={settings.fontSize}
            className={
              split === undefined
                ? '[--code:65px] [--numbers:39px]'
                : // Inline, a diff has two columns of numbers.
                  cx('[--code:123px] [--numbers:113px]', split && '@min-[900px]:[--code:49px] @min-[900px]:[--numbers:39px]')
            }
          />
        </div>
        {split === undefined && settings.minimap && <Minimap />}
      </div>
    </div>
  )
}

/** `--numbers` is where the line numbers end and `--code` where the code starts, from the left. */
function Code({ fontSize, className }: { fontSize: number; className: string }) {
  return (
    <div className={cx('pt-2 font-mono', className)} style={{ fontSize }}>
      {SHOWN.map(([indent = 0, ...words], index) => (
        <div key={index} className={cx('flex h-5 items-center', index === 0 && 'bg-foreground/[0.03]')}>
          <span className="w-(--numbers) shrink-0 text-right leading-5 text-fg-faint tabular-nums select-none">{index + 1}</span>
          <span
            data-line
            className="flex ml-[calc(var(--code)-var(--numbers))] h-full shrink-0 animate-pulse items-center gap-[1ch] motion-reduce:animate-none"
            style={{ paddingLeft: `${indent}ch` }}
          >
            {words.map((length, word) => (
              <span key={word} className={cx('h-2 rounded-[3px]', BAR)} style={{ width: `${length}ch` }} />
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}

/** The same lines at a pixel a letter, as wide as Monaco makes it (80px, less in a narrow editor), left of the scrollbar. */
function Minimap() {
  return (
    <div
      className="mr-3 shrink-0 animate-pulse overflow-hidden pl-2 motion-reduce:animate-none"
      style={{ width: 'min(80px, calc((100cqw - 79px) / 8.8 + 8px))' }}
    >
      {SHOWN.map(([indent = 0, ...words], index) => (
        <div key={index} className="flex h-0.5 gap-px" style={{ paddingLeft: indent }}>
          {words.map((length, word) => (
            <span key={word} className={cx('h-px shrink-0', BAR)} style={{ width: length }} />
          ))}
        </div>
      ))}
    </div>
  )
}
