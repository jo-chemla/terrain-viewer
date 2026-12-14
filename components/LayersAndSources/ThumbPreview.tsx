import type React from "react"
import { useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ExternalLink, GripHorizontal, Loader2, Maximize2, Plus, X } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ResizeCorners, ZoomPanImage, useResizableBox } from "@/components/ui/resizable-box"
import { largerThumbUrl } from "@/lib/iiif-date"
import { brokenThumbs } from "@/lib/coverage-results"
import { cn } from "@/lib/utils"
import { Tip } from "@/components/ui/tooltip"

/** The preview's rendition of an IIIF image: the whole picture at most
 *  2048 px on its long side (one request, no tiles). */
const PREVIEW_PX = 2048

/** One picture the preview window can show. `preview` is a larger picture
 *  than `thumb` when the catalog has one (Map Warper's WMS render, a Commons
 *  file at 1280 px); otherwise an IIIF thumbnail is asked at 2048 px, any
 *  other thumbnail shown as it is. `action` is a button in the window's
 *  header (the coverage list's "Load as overlay": the row's own Use). */
export interface PreviewItem { thumb: string; preview?: string; title: string; detail?: string; url?: string; action?: PreviewAction }
export interface PreviewAction { label: string; onClick: () => void; disabled?: boolean; tip?: string }

/**
 * A list row's (or grid card's) thumbnail that opens a large preview on
 * click. With `onOpen`, the caller owns the preview (an `ImagePreviewDialog`
 * over its whole list, with previous / next); without it, the thumbnail opens
 * its own one-picture preview. The click does not reach the row. A picture
 * that fails to load hides the thumbnail (or shows `fallback` in its place)
 * and is remembered for the session (brokenThumbs): not asked again, and
 * the coverage list counts the item as having no picture.
 *
 * The button is the frame (the caller sizes it: a square, a 4:3 card top)
 * and the picture is pinned to its four sides, so its box is the frame's
 * whatever the browser makes of a percentage height in a button or in a box
 * sized by aspect-ratio. `fit` says how the picture fills it, never
 * distorted: "cover" (cropped, the default) or "contain" (whole, letterboxed).
 */
export function ThumbPreview({ thumb, preview, title, detail, url, className, fit = "cover", onOpen, fallback }: PreviewItem & {
  className?: string; fit?: "cover" | "contain"; onOpen?: (opener: HTMLElement) => void; fallback?: React.ReactNode
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const failed = failedSrc === thumb || brokenThumbs.has(thumb)
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement | null>(null)
  if (failed) return fallback ? <>{fallback}</> : null
  return (
    <>
      {/* Hover only: focus comes back here when the preview closes, and a
       *  tip opened then stood over the page and ate the next Escape. */}
      <Tip content="Click to enlarge" hoverOnly>
        <button
          ref={opener}
          type="button"
          aria-label={`Preview ${title} (enlarge)`}
          className={cn("relative block shrink-0 cursor-zoom-in overflow-hidden rounded border bg-muted p-0", className)}
          onClick={(e) => { e.stopPropagation(); if (onOpen) onOpen(e.currentTarget); else setOpen(true) }}
        >
          {/* Lazy: only the rows scrolled into the list fetch their picture. */}
          <img src={thumb} alt="" loading="lazy" decoding="async" data-fit={fit}
            // max-w-none: the page's base style caps an img at 100% and lets its height follow.
            className={cn("absolute inset-0 block h-full w-full max-w-none", fit === "cover" ? "object-cover object-center" : "object-contain")}
            onError={() => { brokenThumbs.add(thumb); setFailedSrc(thumb) }} />
        </button>
      </Tip>
      {!onOpen && open && <ImagePreviewDialog items={[{ thumb, preview, title, detail, url }]} index={0} onIndexChange={() => {}} onClose={() => setOpen(false)} returnFocus={opener.current} />}
    </>
  )
}

const HEADER_H = 44

/**
 * The large preview: a window over the page, moved by its header and resized
 * from any corner (the image georeferencer's window), with the picture fitted
 * to it, wheel zoom and drag pan (double-click refits). Over a list of
 * several pictures, the left and right arrow keys and the arrow buttons on
 * the window's sides show the previous and next one, in the list's order.
 * Escape, the close button or a click anywhere outside the window closes it.
 * Rendered inside another dialog, it is a nested dialog: Escape closes the
 * preview only.
 */
export function ImagePreviewDialog({ items, index, onIndexChange, onClose, returnFocus }: {
  items: PreviewItem[]
  /** The item shown; null closes the dialog. */
  index: number | null
  onIndexChange: (i: number) => void
  onClose: () => void
  /** Where focus goes back on close (the thumbnail that opened it). */
  returnFocus?: HTMLElement | null
}) {
  const open = index != null && index >= 0 && index < items.length
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      {open && <PreviewWindow items={items} index={index!} onIndexChange={onIndexChange} onClose={onClose} returnFocus={returnFocus} />}
    </Dialog>
  )
}

function PreviewWindow({ items, index, onIndexChange, onClose, returnFocus }: { items: PreviewItem[]; index: number; onIndexChange: (i: number) => void; onClose: () => void; returnFocus?: HTMLElement | null }) {
  const item = items[index]
  const many = items.length > 1
  const hasPrev = index > 0, hasNext = index < items.length - 1
  const go = (d: -1 | 1) => { const i = index + d; if (i >= 0 && i < items.length) onIndexChange(i) }
  const fitRef = useRef<(() => void) | null>(null)
  const { box, start, onPointerMove, onPointerUp } = useResizableBox(() => {
    const vw = window.innerWidth, vh = window.innerHeight
    const w = Math.min(vw - 32, Math.max(360, Math.round(vw * 0.7)))
    const h = Math.min(vh - 32, Math.max(260, Math.round(vh * 0.8)))
    return { x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2), w, h }
  }, { w: 280, h: 200 })
  const stop = (e: React.PointerEvent) => e.stopPropagation()
  // A click outside the window closes: the popup covers the viewport and the
  // window sits in it. Only a press that also STARTED outside, so a drag or
  // a resize ending off the window does not close it.
  const downOutside = useRef(false)
  // The next picture's large rendition, fetched ahead.
  useEffect(() => {
    const n = items[index + 1]
    if (!n) return
    const img = new Image()
    img.src = n.preview ?? largerThumbUrl(n.thumb, PREVIEW_PX)
  }, [items, index])
  const arrow = "absolute top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border bg-background/85 text-foreground shadow-md backdrop-blur-sm transition-opacity hover:bg-background disabled:cursor-default disabled:opacity-30"
  return (
    <DialogContent
      showCloseButton={false}
      // The popup covers the viewport, dimmed: a dialog opened over another
      // one (the coverage list) gets no backdrop of its own from Base UI.
      // z-[80]: above every floating card it opens from (the timeline's tick
      // card is z-[60], portaled to the body, and stayed in front of it).
      className="z-[80] left-0 top-0 block h-dvh w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0 bg-black/40 p-0 shadow-none sm:max-w-none"
      finalFocus={returnFocus?.isConnected ? () => returnFocus : true}
      onPointerDown={(e) => { downOutside.current = e.target === e.currentTarget }}
      onClick={(e) => { e.stopPropagation(); if (downOutside.current && e.target === e.currentTarget) onClose(); downOutside.current = false }}
      onKeyDown={(e) => {
        if (!many || e.altKey || e.ctrlKey || e.metaKey) return
        if (e.key === "ArrowLeft") { e.preventDefault(); go(-1) }
        else if (e.key === "ArrowRight") { e.preventDefault(); go(1) }
      }}
    >
      <div
        className="absolute flex flex-col overflow-hidden rounded-lg border bg-background shadow-lg"
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      >
        <ResizeCorners start={start} onPointerMove={onPointerMove} onPointerUp={onPointerUp} />
        <div
          className="flex min-w-0 shrink-0 cursor-move select-none items-center gap-2 border-b bg-muted/60 px-2"
          style={{ minHeight: HEADER_H, touchAction: "none" }}
          onPointerDown={start(null)} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        >
          <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 py-1">
            <DialogTitle className="truncate text-sm leading-tight" title={item.title}>{item.title}</DialogTitle>
            {item.detail && <DialogDescription className="truncate text-xs" title={item.detail}>{item.detail}</DialogDescription>}
          </div>
          {many && <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-live="polite">{index + 1} / {items.length}</span>}
          <span className="hidden shrink-0 text-xs text-muted-foreground lg:inline">{many ? "← →: previous / next · " : ""}wheel: zoom · drag: pan</span>
          {item.url && (
            <a href={item.url} target="_blank" rel="noopener noreferrer" onPointerDown={stop}
              className="inline-flex shrink-0 items-center gap-1 rounded border bg-background/80 px-1.5 py-0.5 text-xs hover:bg-muted">
              <ExternalLink className="h-3 w-3" /> Source
            </a>
          )}
          <Tip content="Fit the whole image in the window"><button type="button" onPointerDown={stop} onClick={() => fitRef.current?.()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border bg-background/80 px-1.5 py-0.5 text-xs hover:bg-muted">
            <Maximize2 className="h-3 w-3" /> Fit
          </button></Tip>
          {item.action && (
            <Tip content={item.action.tip ?? item.action.label}>
              {/* A span: a disabled button shows no tip. */}
              <span className="shrink-0">
                <button type="button" onPointerDown={stop} disabled={item.action.disabled} onClick={item.action.onClick}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-foreground bg-foreground px-1.5 py-0.5 text-xs text-background hover:opacity-90 disabled:cursor-default disabled:opacity-40">
                  <Plus className="h-3 w-3" /> {item.action.label}
                </button>
              </span>
            </Tip>
          )}
          <DialogClose onPointerDown={stop} aria-label="Close the preview" className="shrink-0 cursor-pointer rounded p-0.5 hover:bg-muted">
            <X className="h-4 w-4" />
          </DialogClose>
        </div>
        <div className="relative min-h-0 flex-1 bg-muted/40">
          {/* Keyed by the item: a new picture starts loading from scratch. */}
          <PreviewImage key={`${index}|${item.thumb}`} item={item} fitRef={fitRef} />
          {many && (
            <>
              <button type="button" className={cn(arrow, "left-2")} disabled={!hasPrev} onClick={() => go(-1)} aria-label="Previous picture (left arrow)">
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button type="button" className={cn(arrow, "right-2")} disabled={!hasNext} onClick={() => go(1)} aria-label="Next picture (right arrow)">
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}
        </div>
      </div>
    </DialogContent>
  )
}

function PreviewImage({ item, fitRef }: { item: PreviewItem; fitRef: React.MutableRefObject<(() => void) | null> }) {
  const large = item.preview ?? largerThumbUrl(item.thumb, PREVIEW_PX)
  const [src, setSrc] = useState(large)
  const [loaded, setLoaded] = useState(false)
  const [broken, setBroken] = useState(false)
  return (
    <>
      {broken ? (
        <p className="p-4 text-sm text-muted-foreground">The picture could not be loaded.</p>
      ) : (
        <ZoomPanImage
          key={src}
          src={src}
          alt={item.title}
          fitRef={fitRef}
          onLoad={() => setLoaded(true)}
          onError={() => {
            // The large rendition failed: the thumbnail itself.
            if (src !== item.thumb) { setSrc(item.thumb); setLoaded(false) } else setBroken(true)
          }}
        />
      )}
      {!loaded && !broken && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}
    </>
  )
}
