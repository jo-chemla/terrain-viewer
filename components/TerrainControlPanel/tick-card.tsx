// The card over a hovered timeline tick: what the item is (source and date,
// name, catalog, resolution, licence, thumbnail when the catalog has one),
// which views show it, one view grid to put it on a view (as the view's
// basemap, or in its overlay stack when the item is an overlay such as a
// warped IIIF map), an overlay's opacity (every view it is on), how much of
// the view it covers and how much of it is in view (the Sources Coverage
// lists' two shares, lib/coverage-in-view.ts, as a 2 x 2 table), a button to
// frame its extent, and one to keep it among the user's own sources. The
// picture is found by lib/item-picture.ts, the same rule as the Sources
// Coverage click card. Stays while the pointer is on it (the panel's hide
// timer is cancelled on enter).
import type React from "react"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { ExternalLink, Maximize2 } from "lucide-react"
import type { ViewId, GridLayoutId } from "@/lib/grid-layouts"
import { Button } from "@/components/ui/button"
import { SourceGridToggle } from "./controls-components"
import { cn } from "@/lib/utils"
import type { TickMeta } from "@/lib/timeline-catalogs"
import { gsdLabel } from "@/lib/gsd"
import { formatAtOffset, hasUtcTime } from "@/lib/date-input"
import { utcOffsetHoursAt } from "@/lib/timezone"
import { Tip } from "@/components/ui/tooltip"
import { itemOverlapStats, overlapPct, type ViewBbox } from "@/lib/coverage-in-view"
import { itemPictureNow, itemPictures, type Picture } from "@/lib/item-picture"
import { ThumbPreview } from "@/components/LayersAndSources/ThumbPreview"
import { OpacityPill } from "@/components/ui/opacity-pill"

/** The tick's picture: the catalog's own or a tile template's at once, an
 *  ELI layer's tile once read (lib/item-picture.ts). */
function useTickPicture(tick: { source: string; ref?: string; meta?: TickMeta }, lng: number, lat: number, zoom: number): Picture | null {
  const at = { lng, lat, zoom }
  const now = itemPictureNow({ thumb: tick.meta?.thumb, preview: tick.meta?.preview, ref: tick.ref }, at)
  const eliId = !now && tick.source === "eli" ? tick.ref : undefined
  const [late, setLate] = useState<{ id: string; pic: Picture } | null>(null)
  useEffect(() => {
    if (!eliId) return
    let live = true
    itemPictures([eliId], (id) => ({ eliId: id }), { lng, lat, zoom }).then((m) => { const pic = m.get(eliId); if (live && pic) setLate({ id: eliId, pic }) }).catch(() => {})
    return () => { live = false }
    // The view's centre and zoom move under a card: the picture asked once per item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eliId])
  return now ?? (late && late.id === eliId ? late.pic : null)
}

export const TickCard: React.FC<{
  tick: { source: string; dateMs: number; label: string; ref?: string; meta?: TickMeta }
  left: number
  top: number
  sourceLabel: string
  headline: string
  itemName: string | null
  activeSides: ViewId[]
  views: ViewId[]
  gridLayout: GridLayoutId
  /** The item is an overlay (stacks on the basemap) rather than a basemap. */
  asOverlay: boolean
  /** Whether the view shows the item. */
  isOn: (side: ViewId) => boolean
  kept: boolean
  /** The item's extent, for the frame button. */
  bounds?: [number, number, number, number]
  /** [lng, lat]: where an item without an extent reads its local time. */
  viewCenter: [number, number]
  /** The view's extent, for the item's overlap with it (none: not shown). */
  viewBounds?: ViewBbox
  /** The map's zoom, for a picture read from the item's tiles. */
  viewZoom: number
  /** An overlay's opacity, 0..1, on every view it is on (undefined: no control). */
  opacity?: number
  onOpacity?: (value: number) => void
  onSend: (side: ViewId) => void
  onFit?: () => void
  onKeep: () => void
  onEnter: () => void
  onLeave: () => void
}> = ({ tick, left, top, sourceLabel, headline, itemName, activeSides, views, gridLayout, asOverlay, isOn, kept, bounds, viewCenter, viewBounds, viewZoom, opacity, onOpacity, onSend, onFit, onKeep, onEnter, onLeave }) => {
  const m = tick.meta
  const catalogItem = !!tick.ref
  const noImage = !!m?.noImage
  // The capture's clock at the item's centre: what the shadows on it follow.
  const [localLng, localLat] = bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : viewCenter
  // The same two shares the Sources Coverage lists filter and sort on.
  const overlap = bounds && viewBounds ? itemOverlapStats(bounds, m?.footprint, viewBounds, viewCenter) : null
  const picture = useTickPicture(tick, viewCenter[0], viewCenter[1], viewZoom)
  const localTime = hasUtcTime(tick.dateMs) ? formatAtOffset(tick.dateMs, utcOffsetHoursAt(localLat, localLng, new Date(tick.dateMs))) : null
  return createPortal(
    <div
      className="fixed z-[60] w-72 -translate-x-1/2 -translate-y-full rounded-md border bg-popover p-2 text-xs shadow-md"
      style={{ left: Math.max(150, Math.min(window.innerWidth - 150, left)), top: top - 6 }}
      onPointerEnter={onEnter} onPointerLeave={onLeave}
    >
      <div className="font-semibold">{headline}</div>
      {itemName ? <div className="leading-snug">{itemName}</div> : <div>{sourceLabel}</div>}
      {itemName && <div className="text-[10px] text-muted-foreground">{sourceLabel}</div>}
      {m && (m.gsd || m.licence || m.provider || m.date) && (
        <div className="text-[10px] text-muted-foreground mt-0.5 space-y-0.5">
          {m.gsd ? <div><span className="font-medium text-foreground/80">GSD:</span> {gsdLabel(m.gsd)}/px</div> : null}
          {m.date ? <Tip content={m.dateSource ? `Read from ${m.dateSource}` : undefined}><div><span className="font-medium text-foreground/80">Date:</span> {m.date}{m.approximate ? <span className="italic"> (approximate{m.dateSource === "title" ? ", year in the title" : ""})</span> : null}</div></Tip> : null}
          {m.date && localTime ? <div><span className="font-medium text-foreground/80">Local:</span> {localTime}</div> : null}
          {m.cloud !== undefined ? <div><span className="font-medium text-foreground/80">Cloud:</span> {Math.round(m.cloud)} %</div> : null}
          {m.provider ? <div><span className="font-medium text-foreground/80">Source:</span> {m.provider}</div> : null}
          {m.licence ? <div><span className="font-medium text-foreground/80">Licence:</span> {m.licence}</div> : null}
        </div>
      )}
      {picture && <ThumbPreview key={picture.thumb} thumb={picture.thumb} preview={picture.preview} title={itemName ?? headline} detail={sourceLabel} url={m?.url} fit="contain" className="mt-1 h-24 w-full" />}
      {m?.url && <a href={m.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] underline text-muted-foreground hover:text-foreground">{noImage ? "item record (JSON)" : "item page"} <ExternalLink className="h-2.5 w-2.5" /></a>}
      {noImage && m?.via && <a href={m.via.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 flex items-center gap-0.5 text-[10px] underline text-muted-foreground hover:text-foreground"><span className="min-w-0 break-words">{m.via.title ?? "source record"}</span> <ExternalLink className="h-2.5 w-2.5 shrink-0" /></a>}
      {overlap && (
        // The Sources Coverage lists' two shares, as a 2 x 2 table: headers, then figures.
        <table className="mt-1 w-full table-fixed border-collapse text-[10px]">
          <thead>
            <tr className="text-muted-foreground">
              <Tip content="How much of the view this item covers"><th className="border px-1 py-0.5 text-left font-medium">Covers the view</th></Tip>
              <Tip content="How much of this item is inside the view"><th className="border px-1 py-0.5 text-left font-medium">In view</th></Tip>
            </tr>
          </thead>
          <tbody>
            <tr className="tabular-nums font-medium">
              <td className="border px-1 py-0.5">{overlapPct(overlap.cover)} <span className="font-normal text-muted-foreground">of the view</span></td>
              <td className="border px-1 py-0.5">{overlapPct(overlap.inView)} <span className="font-normal text-muted-foreground">of the item</span></td>
            </tr>
          </tbody>
        </table>
      )}
      {activeSides.length > 0 && <div className="text-[10px] text-muted-foreground">On map {activeSides.join(", ")}</div>}
      {noImage && (
        // Nothing to put on a view or to keep: the extent can be framed.
        <div className="mt-1.5 space-y-1">
          <p className="rounded border border-dashed px-1.5 py-1 text-[10px] leading-snug">No image published: this catalog lists where and when the image was taken, not the image.</p>
          <Tip content="Frame its extent"><Button size="sm" variant="outline" className="h-6 w-full cursor-pointer text-[11px]" disabled={!bounds || !onFit} onClick={onFit}>
            <Maximize2 className="h-3 w-3 mr-1" />Fit
          </Button></Tip>
        </div>
      )}
      {catalogItem && !noImage && (
        <div className="mt-1.5 space-y-1">
          <div className="flex items-center gap-2">
            <span className="w-16 text-[10px] text-muted-foreground">{asOverlay ? "overlay on" : "basemap of"}</span>
            {/* The view grid, like the sidebar's: a lit view holds the item;
                an overlay comes off a view with a second press. */}
            {views.length > 1 ? (
              <SourceGridToggle gridLayout={gridLayout} isActive={isOn} onSelect={onSend} allowUnpress={asOverlay} />
            ) : (
              <button type="button" className={cn("cursor-pointer rounded border px-2 text-[10px] leading-5", isOn(views[0]) ? "bg-primary text-primary-foreground" : "hover:bg-accent hover:text-accent-foreground")} onClick={() => onSend(views[0])}>{isOn(views[0]) ? "on" : "put"}</button>
            )}
            {/* The overlay's opacity, as on its sidebar row: one value for
                every view it is on. */}
            {opacity !== undefined && onOpacity && <OpacityPill className="ml-auto" value={opacity} onChange={onOpacity} title="This overlay's opacity, on every view it is on" />}
          </div>
          <div className="flex gap-1">
            <Tip content="Frame its extent"><Button size="sm" variant="outline" className="h-6 flex-1 cursor-pointer text-[11px]" disabled={!bounds || !onFit} onClick={onFit}>
              <Maximize2 className="h-3 w-3 mr-1" />Fit
            </Button></Tip>
            {/* Keep: the item joins the sources, and goes on the view if it is on none. */}
            <Button size="sm" variant={kept ? "outline" : "default"} className="h-6 flex-1 cursor-pointer text-[11px]" disabled={kept} onClick={onKeep}>
              {kept ? "In your sources" : "Keep in my sources"}
            </Button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  )
}
