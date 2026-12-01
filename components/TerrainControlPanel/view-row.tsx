// One row of the Bookmarks section, local or remote: a thumbnail on the
// left, the name (and an optional second line) next to it, and the row's
// own action buttons at the end. A local bookmark (bookmarks-section.tsx:
// project header, child view) and a saved view on a provider
// (remote-bookmarks.tsx) are the same row with different actions.
import type React from "react"
import { useRef } from "react"
import { ImageOff } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useIsTruncated } from "@/hooks/use-is-truncated"
import { cn } from "@/lib/utils"

/** What a click on the thumbnail or the name does (restore in place, open
 *  in a new tab on a middle click: bookmarkClickProps). */
type OpenProps = Pick<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "onAuxClick" | "onMouseDown" | "disabled">

export interface ViewRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title: string
  /** A smaller muted line under the name (view count, date and provider). */
  subtitle?: React.ReactNode
  /** The picture's address; null or empty shows a placeholder. */
  thumb?: string | null
  /** False hides the thumbnail (an expanded project's header). */
  showThumb?: boolean
  titleClassName?: string
  /** Replaces the name button (the rename field). */
  titleSlot?: React.ReactNode
  openProps: OpenProps
  openTooltip?: string
  isActive?: boolean
  /** Before the thumbnail: the fold chevron, or a child's indent. */
  leading?: React.ReactNode
  /** The row's buttons, after the name. */
  actions?: React.ReactNode
}

/** The rename field that replaces a row's name in edit mode: Enter or a
 *  click elsewhere saves, Escape cancels (and the blur that follows does not
 *  save). */
export const RenameField: React.FC<{ value: string; onChange: (v: string) => void; onCommit: () => void; onCancel: () => void; className?: string }> = ({ value, onChange, onCommit, onCancel, className }) => {
  const cancelled = useRef(false)
  return (
    <Input
      autoFocus
      value={value}
      aria-label="New name"
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => { if (!cancelled.current) onCommit() }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur()
        if (e.key === "Escape") { cancelled.current = true; onCancel() }
      }}
      className={className ?? "h-8 flex-1 min-w-0 text-sm"}
    />
  )
}

export const ViewRow: React.FC<ViewRowProps> = ({
  title, subtitle, thumb, showThumb = true, titleClassName, titleSlot, openProps, openTooltip = "Load this view",
  isActive, leading, actions, className, children, ...rest
}) => {
  const [nameRef, isNameTruncated] = useIsTruncated<HTMLDivElement>()
  const nameButton = (
    <button type="button" className="flex-1 min-w-0 text-left cursor-pointer disabled:cursor-wait" {...openProps}>
      <div ref={nameRef} className={cn("text-sm truncate", titleClassName)}>{title}</div>
      {subtitle && <div className="text-xs text-muted-foreground truncate">{subtitle}</div>}
    </button>
  )
  return (
    <div
      {...rest}
      className={cn(
        "relative flex items-center gap-1 min-w-0 rounded-md border-2 border-transparent p-0.5",
        isActive && "border-primary p-1.5",
        className,
      )}
    >
      {leading}
      {showThumb && (
        <Tooltip>
          <TooltipTrigger
            delay={0}
            render={
              <button type="button" className="h-10 w-16 shrink-0 overflow-hidden rounded bg-muted cursor-pointer disabled:cursor-wait" {...openProps} aria-label={openTooltip}>
                {thumb ? (
                  <img src={thumb} alt="" loading="lazy" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                    <ImageOff className="h-3.5 w-3.5" />
                  </div>
                )}
              </button>
            }
          />
          <TooltipContent><p>{openTooltip}</p></TooltipContent>
        </Tooltip>
      )}
      {titleSlot ?? (isNameTruncated ? (
        <Tooltip>
          <TooltipTrigger render={nameButton} />
          <TooltipContent><p>{title}</p></TooltipContent>
        </Tooltip>
      ) : nameButton)}
      {actions}
      {children}
    </div>
  )
}
