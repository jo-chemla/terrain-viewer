// The timeline's "Catalogs" select: the historical catalogs tree
// (historical-catalog-tree.tsx, the same tree the Sources Coverage section
// shows under Basemaps · Historical) in a popover.
import type React from "react"
import { useState } from "react"
import { useAtomValue } from "jotai"
import { ChevronDown, Loader2, Library } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { catalogStatusAtom } from "@/lib/timeline-catalogs"
import { HistoricalCatalogTree } from "./historical-catalog-tree"

export const TimelineCatalogPicker: React.FC<{
  selected: string[]
  onChange: (ids: string[]) => void
  /** The view centre [lng, lat], to tell which regional sources cover it. */
  center?: [number, number]
}> = ({ selected, onChange, center }) => {
  const [open, setOpen] = useState(false)
  const { loading } = useAtomValue(catalogStatusAtom)
  const anyLoading = selected.some((id) => loading[id])
  const label = `Catalogs${selected.length ? ` (${selected.length})` : ""}`
  // The library icon, then "Catalogs", its count and the chevron as one
  // item: flex-wrap at a fixed height with overflow hidden, so when the
  // header is too narrow for the words they drop out of sight together and
  // the icon stays (the label is in the tooltip and the aria-label).
  const trigger = (
    <button type="button" aria-label={label} className={cn(
      // No vertical padding: each line is the 24 px inside the border, so the
      // wrapped words cannot peek through it.
      "cursor-pointer flex flex-wrap items-start justify-center content-start gap-x-1 h-[26px] min-w-[28px] shrink overflow-hidden rounded-full border transition-colors font-medium text-[11px] pl-[6px] pr-2.5",
      selected.length ? "text-slate-900 bg-amber-100 border-transparent" : "text-muted-foreground border-border hover:bg-primary hover:text-primary-foreground hover:border-transparent",
    )}>
      <span className="flex h-6 items-center shrink-0">{anyLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Library className="h-3.5 w-3.5" />}</span>
      <span className="flex items-center gap-1 h-6 whitespace-nowrap" aria-hidden>
        Catalogs
        {selected.length > 0 && <span className="rounded-full bg-slate-900/10 px-1 leading-3.5 tabular-nums">{selected.length}</span>}
        <ChevronDown className="h-3 w-3" />
      </span>
    </button>
  )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip content={label}><PopoverTrigger render={trigger} /></Tip>
      <PopoverContent align="end" className="w-[26rem] max-w-[calc(100vw-1rem)] p-2 max-h-[min(54rem,calc(100vh-7rem))] overflow-y-auto">
        <HistoricalCatalogTree selected={selected} onChange={onChange} center={center} />
      </PopoverContent>
    </Popover>
  )
}
