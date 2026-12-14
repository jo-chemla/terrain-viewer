import { useAtomValue } from "jotai"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { iteratorNavAtom } from "@/components/TerrainControlPanel/TerraDrawSystem"
import { Tip } from "@/components/ui/tooltip"

/** While the Feature Iterator runs: two round buttons halfway down the map,
 *  one at its left edge and one at its right edge (left of the sidebar when
 *  it is open), stepping to the previous and the next feature like the
 *  panel's own chevrons. Kept out of data-snapshot-root, so snapshots leave
 *  them out. Also shown in an embed, where the sidebar is often folded. */
export function IteratorChevrons({ leftPx, rightPx, bottomPx }: {
  /** Distance from the map's left edge. */
  leftPx: number
  /** Distance from the map's right edge (the sidebar's footprint included). */
  rightPx: number
  /** What covers the bottom of the map (the timeline, a profile, the sheet
   *  bar): the buttons centre on the part above it. */
  bottomPx: number
}) {
  const nav = useAtomValue(iteratorNavAtom)
  if (!nav || nav.total < 2) return null
  const top = `calc((100% - ${bottomPx}px) / 2)`
  const cls = "absolute z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/90 text-foreground shadow-md backdrop-blur-sm cursor-pointer transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  const label = (dir: string) => `${dir} feature (${nav.index + 1} of ${nav.total})`
  return (
    <>
      <Tip content={label("Previous")} side="right">
        <button type="button" className={cls} style={{ left: leftPx, top }} aria-label={label("Previous")} onClick={() => nav.step(-1)}>
          <ChevronLeft className="h-5 w-5" />
        </button>
      </Tip>
      <Tip content={label("Next")} side="left">
        <button type="button" className={cls} style={{ right: rightPx, top }} aria-label={label("Next")} onClick={() => nav.step(1)}>
          <ChevronRight className="h-5 w-5" />
        </button>
      </Tip>
    </>
  )
}
