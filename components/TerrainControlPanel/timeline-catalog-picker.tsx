// The timeline's "Catalogs" select: the historical catalogs tree
// (historical-catalog-tree.tsx, the same tree the Sources Coverage section
// shows under Basemaps · Historical) in a popover.
import type React from "react"
import { useState } from "react"
import { useAtomValue } from "jotai"
import { ChevronDown, Loader2, Library } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { catalogStatusAtom } from "@/lib/timeline-catalogs"
import { HistoricalCatalogTree } from "./historical-catalog-tree"

export const TimelineCatalogPicker: React.FC<{
  selected: string[]
  onChange: (ids: string[]) => void
  /** The view centre [lng, lat], to tell which regional sources cover it. */
  center?: [number, number]
  /** The narrow timeline header: the library icon alone (the count as a
   *  badge), the label moving to the tooltip and aria-label, so the
   *  Sources button beside it gets the room. */
  iconOnly?: boolean
}> = ({ selected, onChange, center, iconOnly = false }) => {
  const [open, setOpen] = useState(false)
  const { loading } = useAtomValue(catalogStatusAtom)
  const anyLoading = selected.some((id) => loading[id])
  const label = `Catalogs${selected.length ? ` (${selected.length})` : ""}`
  const trigger = (
    <button type="button" aria-label={iconOnly ? label : undefined} className={cn(
      "cursor-pointer relative flex items-center gap-1 shrink-0 whitespace-nowrap rounded-full border transition-colors font-medium text-[11px]",
      iconOnly ? "p-1.5" : "px-2.5 py-0.5",
      selected.length ? "text-slate-900 bg-amber-100 border-transparent" : "text-muted-foreground border-border hover:bg-primary hover:text-primary-foreground hover:border-transparent",
    )}>
      {iconOnly && anyLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Library className={iconOnly ? "h-3.5 w-3.5" : "h-3 w-3"} />}
      {!iconOnly && label}
      {!iconOnly && (anyLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <ChevronDown className="h-3 w-3" />)}
      {iconOnly && selected.length > 0 && (
        <span className="absolute -top-1 -right-1 min-w-3.5 h-3.5 px-0.5 rounded-full bg-primary text-primary-foreground text-[9px] leading-3.5 text-center" aria-hidden>{selected.length}</span>
      )}
    </button>
  )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {iconOnly ? (
        <Tooltip>
          <TooltipTrigger render={<PopoverTrigger render={trigger} />} />
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ) : (
        <PopoverTrigger render={trigger} />
      )}
      <PopoverContent align="end" className="w-[26rem] max-w-[calc(100vw-1rem)] p-2 max-h-[min(54rem,calc(100vh-7rem))] overflow-y-auto">
        <HistoricalCatalogTree selected={selected} onChange={onChange} center={center} />
      </PopoverContent>
    </Popover>
  )
}
