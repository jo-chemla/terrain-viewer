// The timeline's two overlap filters, the Sources Coverage list's "Covers
// view" and "In view" as minimum-share selects: a catalog item's tick shows
// only when it covers at least that share of the view, and at least that
// share of it is in view. Persisted (timelineMinCoverAtom,
// timelineMinInViewAtom); shown in the timeline's Catalogs picker and in
// Sources Coverage's controls.
import type React from "react"
import { useAtom } from "jotai"
import { timelineMinCoverAtom, timelineMinInViewAtom } from "@/lib/settings-atoms"
import { TIMELINE_OVERLAP_STEPS } from "@/lib/timeline-pills"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

const OverlapSelect: React.FC<{ value: number; onChange: (v: number) => void; short: string; tip: string }> = ({ value, onChange, short, tip }) => {
  const items = Object.fromEntries(TIMELINE_OVERLAP_STEPS.map((v) => [String(v), v ? `${short} ≥ ${Math.round(v * 100)}%` : `${short}: any`]))
  // A value stored by another step list still shows (as its own label).
  if (!(String(value) in items)) items[String(value)] = `${short} ≥ ${Math.round(value * 100)}%`
  return (
    <Tip content={tip}>
      <div className="flex min-w-0 flex-[0_1_8.5rem]">
        <Select value={String(value)} onValueChange={(v) => onChange(Number(v))} items={items}>
          <SelectTrigger size="sm" aria-label={tip} className={cn("h-6 w-full min-w-0 cursor-pointer text-[11px]", value > 0 && "border-foreground")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(items).map(([k, label]) => <SelectItem key={k} value={k} className="text-xs">{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </Tip>
  )
}

export const TimelineOverlapFilters: React.FC<{ className?: string }> = ({ className }) => {
  const [minCover, setMinCover] = useAtom(timelineMinCoverAtom)
  const [minInView, setMinInView] = useAtom(timelineMinInViewAtom)
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <OverlapSelect value={minCover} onChange={setMinCover} short="Covers view" tip="Timeline: only the catalog items covering at least this share of the view (a provider's dates always show)" />
      <OverlapSelect value={minInView} onChange={setMinInView} short="In view" tip="Timeline: only the catalog items with at least this share of their extent in the view; drops country-wide maps when zoomed on a city" />
    </div>
  )
}
