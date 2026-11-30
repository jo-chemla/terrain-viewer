import type React from "react"
import { useCallback, useEffect, useRef, useState } from "react"

/**
 * A box placed by left/top/width/height, moved by a handle (its header) and
 * resized from any corner: the image georeferencer's window and the coverage
 * thumbnail preview share it. `start(null)` on the header's pointer-down
 * moves the box, `<ResizeCorners>` gives the four corner handles.
 */
export type Box = { x: number; y: number; w: number; h: number }

export function useResizableBox(initial: () => Box, min = { w: 320, h: 200 }) {
  const [box, setBox] = useState(initial)
  const dragRef = useRef<{ x: number; y: number; box: Box; corner: string | null } | null>(null)
  const boxRef = useRef(box); boxRef.current = box
  const start = useCallback((corner: string | null) => (e: React.PointerEvent) => {
    e.stopPropagation()
    dragRef.current = { x: e.clientX, y: e.clientY, box: boxRef.current, corner }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }, [])
  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.corner) { setBox({ ...d.box, x: Math.max(0, d.box.x + dx), y: Math.max(0, d.box.y + dy) }); return }
    let { x, y, w, h } = d.box
    if (d.corner.includes("e")) w = Math.max(min.w, d.box.w + dx)
    if (d.corner.includes("s")) h = Math.max(min.h, d.box.h + dy)
    if (d.corner.includes("w")) { w = Math.max(min.w, d.box.w - dx); x = d.box.x + d.box.w - w }
    if (d.corner.includes("n")) { h = Math.max(min.h, d.box.h - dy); y = d.box.y + d.box.h - h }
    setBox({ x, y, w, h })
  }, [min.w, min.h])
  const onPointerUp = useCallback(() => { dragRef.current = null }, [])
  return { box, setBox, start, onPointerMove, onPointerUp }
}

/** The four corner handles of a `useResizableBox` box (its container is
 *  `position: fixed` or `relative`). */
export function ResizeCorners({ start, onPointerMove, onPointerUp }: Pick<ReturnType<typeof useResizableBox>, "start" | "onPointerMove" | "onPointerUp">) {
  const corner = (c: string, cls: string) => (
    <div key={c} className={`absolute z-10 h-3.5 w-3.5 ${cls}`} style={{ cursor: c === "nw" || c === "se" ? "nwse-resize" : "nesw-resize", touchAction: "none" }}
      onPointerDown={start(c)} onPointerMove={onPointerMove} onPointerUp={onPointerUp} />
  )
  return <>{corner("nw", "left-0 top-0")}{corner("ne", "right-0 top-0")}{corner("sw", "bottom-0 left-0")}{corner("se", "bottom-0 right-0")}</>
}

/**
 * An image fitted to its box, zoomed by the wheel about the cursor and
 * panned by dragging (the georeferencer's image pane, without its points).
 * Refits when the box is resized until the user zooms or pans, and when
 * the picture changes (key it by `src`); `fitRef` is set to the fit, for a Fit button.
 */
export function ZoomPanImage({ src, alt, onLoad, onError, fitRef, className }: {
  src: string
  alt: string
  onLoad?: () => void
  onError?: () => void
  fitRef?: React.MutableRefObject<(() => void) | null>
  className?: string
}) {
  const paneRef = useRef<HTMLDivElement>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [view, setView] = useState({ scale: 0, tx: 0, ty: 0 })
  const touchedRef = useRef(false)
  const dragRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)

  const fit = useCallback(() => {
    const el = paneRef.current
    if (!el || !natural) return
    const w = el.clientWidth, h = el.clientHeight
    if (!w || !h) return
    const scale = Math.min(w / natural.w, h / natural.h)
    touchedRef.current = false
    setView({ scale, tx: (w - natural.w * scale) / 2, ty: (h - natural.h * scale) / 2 })
  }, [natural])
  if (fitRef) fitRef.current = fit
  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    fit()
    const ro = new ResizeObserver(() => { if (!touchedRef.current) fit() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  // Native, non-passive: React's onWheel is passive, so preventDefault there
  // would not stop the page or the list under the dialog from scrolling.
  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const r = el.getBoundingClientRect()
      const mx = e.clientX - r.left, my = e.clientY - r.top
      touchedRef.current = true
      setView((v) => {
        if (!v.scale) return v
        const scale = Math.min(Math.max(v.scale * Math.exp(-e.deltaY * 0.0015), 0.02), 40)
        const ix = (mx - v.tx) / v.scale, iy = (my - v.ty) / v.scale
        return { scale, tx: mx - ix * scale, ty: my - iy * scale }
      })
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  return (
    <div
      ref={paneRef}
      className={`relative h-full w-full select-none overflow-hidden cursor-grab active:cursor-grabbing ${className ?? ""}`}
      style={{ touchAction: "none" }}
      onPointerDown={(e) => { dragRef.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty }; e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={(e) => {
        const d = dragRef.current
        if (!d) return
        touchedRef.current = true
        setView((v) => ({ ...v, tx: d.tx + e.clientX - d.x, ty: d.ty + e.clientY - d.y }))
      }}
      onPointerUp={() => { dragRef.current = null }}
      onDoubleClick={fit}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        decoding="async"
        className="absolute left-0 top-0 max-w-none"
        style={natural && view.scale > 0
          ? { width: natural.w * view.scale, height: natural.h * view.scale, transform: `translate(${view.tx}px, ${view.ty}px)`, imageRendering: view.scale > 2 ? "pixelated" : "auto" }
          : { visibility: "hidden" }}
        onLoad={(e) => { const im = e.currentTarget; setNatural({ w: im.naturalWidth || 1, h: im.naturalHeight || 1 }); onLoad?.() }}
        onError={onError}
      />
    </div>
  )
}
