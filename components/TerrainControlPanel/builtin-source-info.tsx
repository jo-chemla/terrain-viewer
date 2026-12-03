// The info dialog of a built-in imagery source: a fixed-address basemap
// (Google Hybrid, Bing Aerial, Esri... lib/basemap-sources.ts) or a dated
// source (Wayback, Google Earth historical, Planet, HLS, EOX...
// lib/dated-imagery.ts). The same dialog a user's own source opens
// (source-metadata.tsx), fed the built-in's record and its tile addresses.
//
// Three places open it: the Worldwide Defaults rows of Basemaps and Overlays
// (raster-basemap-section.tsx), the pills of the historical timeline's
// Sources popover (historical-timeline-panel.tsx) and Source info's basemap
// rows (SourceInfoSection.tsx). Until 2026-12-04 only the last one did, so
// the button was missing where the sources are picked.
import type React from "react"
import { useState } from "react"
import { Info } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { builtinBasemap } from "@/lib/basemap-sources"
import { findDatedImagery } from "@/lib/dated-imagery"
import { SourceMetadataDialog } from "./source-metadata"

export type BuiltinSourceRef = { id: string; dateMs?: number | null }

/** Whether a source id has a built-in record to show ("osm", "none" and the
 *  combined "historical" entry have none). */
export function hasBuiltinSourceInfo(id: string | null | undefined): boolean {
  return !!findDatedImagery(id) || !!builtinBasemap(id)
}

/** The record the dialog lists: the entry's public fields, plus the date
 *  shown for a dated source. */
export function builtinSourceRecord(ref: BuiltinSourceRef | null): Record<string, unknown> | null {
  if (!ref) return null
  const dated = findDatedImagery(ref.id)
  const e = dated ?? builtinBasemap(ref.id)
  if (!e) return null
  const date = dated && dated.granularity !== "current" && ref.dateMs ? new Date(ref.dateMs).toISOString().slice(0, 10) : undefined
  return { id: e.id, name: e.name, description: e.description, ...(date ? { imageryDate: date } : {}), infoUrl: e.infoUrl, attribution: e.attribution, maxzoom: e.maxzoom, tileSize: e.tileSize, ...(e.bounds ? { bounds: e.bounds } : {}), ...(e.apiKey ? { apiKey: e.apiKey } : {}) }
}

export const BuiltinSourceInfoDialog: React.FC<{ info: BuiltinSourceRef | null; onClose: () => void }> = ({ info, onClose }) => (
  <SourceMetadataDialog
    source={builtinSourceRecord(info)}
    onClose={onClose}
    tileRef={info ? (findDatedImagery(info.id) ? { kind: "dated", id: info.id, dateMs: info.dateMs } : { kind: "basemap", id: info.id }) : undefined}
    description="A built-in source: its tile URL and the tile service's equivalent."
  />
)

/** The (i) of a built-in source's row, with its own dialog: the same ghost
 *  icon button the user's own source rows carry (custom-source-details.tsx).
 *  Renders nothing for an id with no record. */
export const BuiltinSourceInfoButton: React.FC<{ id: string; name: string; dateMs?: number | null }> = ({ id, name, dateMs }) => {
  const [open, setOpen] = useState(false)
  if (!hasBuiltinSourceInfo(id)) return null
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 cursor-pointer" aria-label={`${name}: details`} data-source-info={id} onClick={() => setOpen(true)}>
              <Info className="h-4 w-4" />
            </Button>
          }
        />
        <TooltipContent><p>Details</p></TooltipContent>
      </Tooltip>
      <BuiltinSourceInfoDialog info={open ? { id, dateMs } : null} onClose={() => setOpen(false)} />
    </>
  )
}
