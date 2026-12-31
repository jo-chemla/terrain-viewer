import type { AppState } from "@/lib/app-state"
import type React from "react"
import { ExternalLink } from "lucide-react"
import { Label } from "@/components/ui/label"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Tooltip, TooltipContent, TooltipTrigger, TruncTip } from "@/components/ui/tooltip"
import { type Bounds } from "@/lib/controls-utils"
import type { TerrainSourceEntry } from "@/lib/source-schema"
import { SourceInfoDialog } from "./source-info-dialog"

/** A Worldwide Default's name in its row: a library entry's region prefix
 *  ("Global - ") says nothing in a list of global sources. */
export function defaultsRowName(entry: TerrainSourceEntry): string {
  return entry.name.replace(/^(Global|[A-Z]{3}) - /, "")
}

/** A Worldwide Default's row: its name, the info dialog, its documentation. */
export const SourceDetails: React.FC<{
  entry: TerrainSourceEntry; linkHref: (link: string) => string; getMapBounds: () => Bounds; state?: AppState
  /** Split layouts: the label click activates the source on every view
   *  (the grid toggle beside it picks single views). */
  onSelect?: (key: string) => void
}> = ({ entry, linkHref, getMapBounds, state, onSelect }) => (
  <>
    {/* Split layouts: the click hint; otherwise the full name when the
     *  label is cut off (TruncTip, per the overflow rule). */}
    <TruncTip content={onSelect ? `${entry.name}: use on every view` : entry.name}>
      <Label htmlFor={`source-${entry.id}`} onClick={onSelect ? () => onSelect(entry.id) : undefined} className="flex-1 text-sm truncate min-w-0 cursor-pointer">
        <span className="truncate min-w-0">{defaultsRowName(entry)}</span>
      </Label>
    </TruncTip>
    {/* No datum badge here. An "ellipsoidal" pill next to the name read as a
     *  warning on a source that is not wrong, just referenced differently, and
     *  it crowded a row that already carries two icon buttons. The fact still
     *  lives in the source info dialog (i) and in the Terrain Sources docs. */}
    <SourceInfoDialog entry={entry} getMapBounds={getMapBounds} state={state} />
    {entry.infoUrl && (
      <Tooltip>
        <TooltipTrigger
          render={
            // A real link: a middle click, a long press on a phone and the browser's own link menu work.
            <a href={linkHref(entry.infoUrl)} target="_blank" rel="noopener noreferrer" aria-label={`Open the documentation of ${entry.name}`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "h-8 w-8 shrink-0 cursor-pointer")}>
              <ExternalLink className="h-4 w-4" />
            </a>
          }
        />
        <TooltipContent><p>Open documentation</p></TooltipContent>
      </Tooltip>
    )}
  </>
)
