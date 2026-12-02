import type React from "react"
import { useRef, useState } from "react"
import { ExternalLink, GripHorizontal, Loader2, Maximize2, X } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { ResizeCorners, ZoomPanImage, useResizableBox } from "@/components/ui/resizable-box"
import { largerThumbUrl } from "@/lib/iiif-date"
import { cn } from "@/lib/utils"
import { Tip } from "@/components/ui/tooltip"

/** The preview's rendition of an IIIF image: the whole picture at most
 *  2048 px on its long side (one request, no tiles). */
const PREVIEW_PX = 2048

/**
 * A list row's thumbnail that opens a large preview on click: a dialog over
 * the list, moved by its header and resized from any corner (the image
 * georeferencer's window), with the picture fitted to it, wheel zoom and
 * drag pan (double-click refits). An IIIF thumbnail is asked at 2048 px, any
 * other picture is shown as it is (the catalogs give no larger one); if the
 * large one fails, the thumbnail. Title, detail line (date, collection,
 * resolution) and a link to the item's page when there is one. Escape closes
 * the preview only (a nested dialog), not the list. The click does not reach
 * the row.
 */
export function ThumbPreview({ thumb, title, detail, url, className }: { thumb: string; title: string; detail?: string; url?: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  if (failed) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tip content="Click to enlarge">
        <DialogTrigger
          render={<button type="button" aria-label={`Preview ${title}`} className={cn("shrink-0 cursor-zoom-in rounded border bg-muted p-0 overflow-hidden", className)} />}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Lazy: only the rows scrolled into the list fetch their picture. */}
          <img src={thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailed(true)} />
        </DialogTrigger>
      </Tip>
      {open && <PreviewWindow thumb={thumb} title={title} detail={detail} url={url} />}
    </Dialog>
  )
}

const HEADER_H = 44

function PreviewWindow({ thumb, title, detail, url }: { thumb: string; title: string; detail?: string; url?: string }) {
  const large = largerThumbUrl(thumb, PREVIEW_PX)
  const [src, setSrc] = useState(large)
  const [loaded, setLoaded] = useState(false)
  const [broken, setBroken] = useState(false)
  const fitRef = useRef<(() => void) | null>(null)
  const { box, start, onPointerMove, onPointerUp } = useResizableBox(() => {
    const vw = window.innerWidth, vh = window.innerHeight
    const w = Math.min(vw - 32, Math.max(360, Math.round(vw * 0.7)))
    const h = Math.min(vh - 32, Math.max(260, Math.round(vh * 0.8)))
    return { x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2), w, h }
  }, { w: 280, h: 200 })
  const stop = (e: React.PointerEvent) => e.stopPropagation()
  return (
    <DialogContent
      showCloseButton={false}
      className="flex flex-col gap-0 p-0 max-w-none sm:max-w-none translate-x-0 translate-y-0"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      onClick={(e) => e.stopPropagation()}
    >
      <ResizeCorners start={start} onPointerMove={onPointerMove} onPointerUp={onPointerUp} />
      <div
        className="flex shrink-0 cursor-move select-none items-center gap-2 border-b bg-muted/60 px-2 min-w-0"
        style={{ minHeight: HEADER_H, touchAction: "none" }}
        onPointerDown={start(null)} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      >
        <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 py-1">
          <DialogTitle className="truncate text-sm leading-tight" title={title}>{title}</DialogTitle>
          {detail && <DialogDescription className="truncate text-xs" title={detail}>{detail}</DialogDescription>}
        </div>
        <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">wheel: zoom · drag: pan · double-click: fit</span>
        {url && (
          <a href={url} target="_blank" rel="noopener noreferrer" onPointerDown={stop}
            className="inline-flex shrink-0 items-center gap-1 rounded border bg-background/80 px-1.5 py-0.5 text-xs hover:bg-muted">
            <ExternalLink className="h-3 w-3" /> Source
          </a>
        )}
        <Tip content="Fit the whole image in the window"><button type="button" onPointerDown={stop} onClick={() => fitRef.current?.()}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border bg-background/80 px-1.5 py-0.5 text-xs hover:bg-muted">
          <Maximize2 className="h-3 w-3" /> Fit
        </button></Tip>
        <DialogClose onPointerDown={stop} aria-label="Close the preview" className="shrink-0 cursor-pointer rounded p-0.5 hover:bg-muted">
          <X className="h-4 w-4" />
        </DialogClose>
      </div>
      <div className="relative min-h-0 flex-1 bg-muted/40">
        {broken ? (
          <p className="p-4 text-sm text-muted-foreground">The picture could not be loaded.</p>
        ) : (
          <ZoomPanImage
            key={src}
            src={src}
            alt={title}
            fitRef={fitRef}
            onLoad={() => setLoaded(true)}
            onError={() => {
              // The 2048-px rendition failed: the thumbnail itself.
              if (src !== thumb) { setSrc(thumb); setLoaded(false) } else setBroken(true)
            }}
          />
        )}
        {!loaded && !broken && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>
    </DialogContent>
  )
}
