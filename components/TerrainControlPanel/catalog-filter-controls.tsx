// The controls that apply to every catalog and every footprint, one block
// shown in the timeline's Catalogs picker and in Sources Coverage's
// Controls (until 2026-12-14 each place laid its own out as a wrapping row,
// so the switches and the two selects fell wherever the width put them).
//
// Two columns of switches, labels aligned:
//   what the catalogs are asked     | what the map draws
//   Follow the view                 | Footprints on the map
//   Within the timeline window      | Outline the timeline's items
//     Unknown dates too (indented, with the window filter on)
// then the two overlap filters on one row, one per column, same width:
// "Covers view" and "In view" as minimum shares (a catalog item's tick shows
// only when it covers at least that share of the view, and at least that
// share of it is in view). Persisted (timelineMinCoverAtom,
// timelineMinInViewAtom and the switches' atoms).
import type React from "react"
import { useAtom } from "jotai"
import {
  coverageFootprintsDrawnAtom, timelineFollowViewportAtom, timelineItemOutlinesOnAtom, timelineMinCoverAtom,
  timelineMinInViewAtom, timelineShowUndatedAtom, timelineWindowFilterAtom,
} from "@/lib/settings-atoms"
import { TIMELINE_OVERLAP_STEPS } from "@/lib/timeline-pills"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** One switch and its label, the label wrapping under itself (never under
 *  the switch) when the column is narrow. A small switch at its real size:
 *  the scale-75 used before kept the full-size box, so the gap after it
 *  looked uneven. */
export const SwitchCell: React.FC<{ checked: boolean; onChange: (v: boolean) => void; label: string; tip: string; className?: string }> = ({ checked, onChange, label, tip, className }) => (
  <Tip content={tip}>
    <label className={cn("flex min-w-0 cursor-pointer items-center gap-1.5 py-px text-[11px] leading-tight", className)}>
      <Switch checked={checked} onCheckedChange={onChange} className="h-3.5 w-6 cursor-pointer [&_[data-slot=switch-thumb]]:size-3" />
      <span className="min-w-0 break-words">{label}</span>
    </label>
  </Tip>
)

/** Two columns of SwitchCells (or anything), the same grid as the block. */
export const SwitchGrid: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-1", className)}>{children}</div>
)

const OverlapSelect: React.FC<{ value: number; onChange: (v: number) => void; short: string; tip: string }> = ({ value, onChange, short, tip }) => {
  const items = Object.fromEntries(TIMELINE_OVERLAP_STEPS.map((v) => [String(v), v ? `${short} ≥ ${Math.round(v * 100)}%` : `${short}: any`]))
  // A value stored by another step list still shows (as its own label).
  if (!(String(value) in items)) items[String(value)] = `${short} ≥ ${Math.round(value * 100)}%`
  return (
    <Tip content={tip}>
      <div className="flex min-w-0">
        <Select value={String(value)} onValueChange={(v) => onChange(Number(v))} items={items}>
          <SelectTrigger size="sm" aria-label={tip} className={cn("h-7 data-[size=sm]:h-7 w-full min-w-0 cursor-pointer px-2 py-0 text-[11px]", value > 0 && "border-foreground")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(items).map(([k, label]) => <SelectItem key={k} value={k} className="text-xs">{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </Tip>
  )
}

export const CatalogFilterControls: React.FC<{
  className?: string
  /** Sources Coverage: switching the footprints on also turns its master switch on. */
  onFootprintsChange?: (on: boolean) => void
}> = ({ className, onFootprintsChange }) => {
  const [follow, setFollow] = useAtom(timelineFollowViewportAtom)
  const [windowFilter, setWindowFilter] = useAtom(timelineWindowFilterAtom)
  const [showUndated, setShowUndated] = useAtom(timelineShowUndatedAtom)
  const [footprints, setFootprints] = useAtom(coverageFootprintsDrawnAtom)
  const [itemOutlines, setItemOutlines] = useAtom(timelineItemOutlinesOnAtom)
  const [minCover, setMinCover] = useAtom(timelineMinCoverAtom)
  const [minInView, setMinInView] = useAtom(timelineMinInViewAtom)
  return (
    <SwitchGrid className={className}>
      <div className="min-w-0 space-y-1">
        <SwitchCell checked={follow} onChange={setFollow} label="Follow the view" tip="Off: the catalogs are not asked again as the map moves, so the ticks and lists stay as they are; on again asks them for the current view" />
        <SwitchCell checked={windowFilter} onChange={setWindowFilter} label="Within the timeline window" tip="Only items dated within the timeline's current window (STAC searches pass it to the server); the catalogs are asked again when this changes" />
        {windowFilter && <SwitchCell className="pl-3" checked={showUndated} onChange={setShowUndated} label="Unknown dates too" tip="With the window filter on, also the items with no known date (a map with no year): their footprints and list rows. Off: only items dated within the window" />}
      </div>
      <div className="min-w-0 space-y-1">
        <SwitchCell checked={footprints} onChange={onFootprintsChange ?? setFootprints} label="Footprints on the map" tip="Every footprint drawn on the map: the coverage sources' and each item the catalogs found, in its catalog's colour. Off: nothing drawn or clickable on the map, the lists, counts and ticks kept" />
        <SwitchCell checked={itemOutlines} onChange={setItemOutlines} label="Outline the timeline's items" tip="The catalog items in the timeline's window outlined on the map, in their catalog's colour; the one under the pointer on the timeline is drawn bolder" />
      </div>
      <OverlapSelect value={minCover} onChange={setMinCover} short="Covers view" tip="Timeline: only the catalog items covering at least this share of the view (a provider's dates always show)" />
      <OverlapSelect value={minInView} onChange={setMinInView} short="In view" tip="Timeline: only the catalog items with at least this share of their extent in the view; drops country-wide maps when zoomed on a city" />
    </SwitchGrid>
  )
}
