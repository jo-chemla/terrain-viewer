import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { largerThumbUrl } from "@/lib/iiif-date"
import { cn } from "@/lib/utils"

/**
 * A list row's thumbnail that opens a larger preview on click: the picture
 * (an IIIF thumbnail asked at 1024 px, any other one as it is), the item's
 * title and detail line (its date, collection, resolution). Closes on a click
 * outside or Escape. The click does not reach the row.
 */
export function ThumbPreview({ thumb, title, detail, className }: { thumb: string; title: string; detail?: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  const [largeFailed, setLargeFailed] = useState(false)
  if (failed) return null
  const large = largerThumbUrl(thumb)
  return (
    <Popover>
      <PopoverTrigger
        render={<button type="button" aria-label={`Preview ${title}`} title="Click to enlarge" className={cn("shrink-0 cursor-zoom-in rounded border bg-muted p-0 overflow-hidden", className)} />}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Lazy: only the rows scrolled into the list fetch their picture. */}
        <img src={thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailed(true)} />
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-[min(28rem,calc(100vw-2rem))] p-2" onClick={(e) => e.stopPropagation()}>
        <img src={largeFailed ? thumb : large} alt={title} decoding="async" className="block max-h-[min(28rem,70vh)] max-w-full rounded object-contain bg-muted mx-auto"
          onError={() => { if (!largeFailed && large !== thumb) setLargeFailed(true) }} />
        <div className="mt-2 min-w-0 text-sm font-medium break-words">{title}</div>
        {detail && <div className="text-xs text-muted-foreground break-words">{detail}</div>}
      </PopoverContent>
    </Popover>
  )
}
