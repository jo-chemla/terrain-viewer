import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

// One horizontally scrollable row that never wraps: the historical
// timeline's source and resolution pills, which wrapped into a tall stack
// when the panel was narrow (a docs iframe embed about 800 px wide). The
// scrollbar is hidden; a vertical mouse wheel scrolls it sideways, and a
// mask-image fade marks each edge that still hides pills, updated on scroll
// and resize. The content is right-aligned while it fits (its auto left
// margin, which never pushes content out of reach the way justify-end does).
const FADE_PX = 24

export function ScrollFadeRow({ className, innerClassName, children }: { className?: string; innerClassName?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })

  const update = useCallback(() => {
    const el = ref.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    const left = el.scrollLeft > 1
    const right = max - el.scrollLeft > 1
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    if (innerRef.current) ro.observe(innerRef.current)
    // Not a React onWheel: React's wheel listener is passive, so it cannot
    // stop the page (or a parent) from scrolling vertically instead.
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      const max = el.scrollWidth - el.clientWidth
      const next = Math.max(0, Math.min(max, el.scrollLeft + e.deltaY))
      if (next === el.scrollLeft) return
      e.preventDefault()
      el.scrollLeft = next
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => {
      ro.disconnect()
      el.removeEventListener("wheel", onWheel)
    }
  }, [update])

  const mask = edges.left || edges.right
    ? `linear-gradient(to right, ${edges.left ? `transparent, #000 ${FADE_PX}px` : "#000"}, ${edges.right ? `#000 calc(100% - ${FADE_PX}px), transparent` : "#000"})`
    : undefined

  return (
    <div
      ref={ref}
      onScroll={update}
      className={cn("flex min-w-0 overflow-x-auto overflow-y-hidden scrollbar-none", className)}
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
    >
      <div ref={innerRef} className={cn("flex items-center flex-nowrap shrink-0 ml-auto", innerClassName)}>
        {children}
      </div>
    </div>
  )
}
