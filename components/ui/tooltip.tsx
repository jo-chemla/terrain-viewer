'use client'

import * as React from 'react'
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'

import { cn } from '@/lib/utils'

const TooltipProvider = TooltipPrimitive.Provider

function Tooltip({
  disableHoverablePopup = true,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root disableHoverablePopup={disableHoverablePopup} {...props} />
}

const TooltipTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<typeof TooltipPrimitive.Trigger>
>((props, ref) => {
  return <TooltipPrimitive.Trigger ref={ref} {...props} />
})
TooltipTrigger.displayName = 'TooltipTrigger'

const TooltipContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<typeof TooltipPrimitive.Popup> &
    Pick<
      React.ComponentProps<typeof TooltipPrimitive.Positioner>,
      'side' | 'sideOffset' | 'align' | 'alignOffset'
    >
>(({ className, side, sideOffset = 4, align, alignOffset, ...props }, ref) => {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        className="z-[9999]"
      >
        <TooltipPrimitive.Popup
          ref={ref}
          className={cn(
            'break-words hyphens-auto w-fit break-words max-w-[240px] overflow-hidden rounded-md bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-md origin-(--transform-origin) transition-[transform,opacity] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0',
            className,
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
})
TooltipContent.displayName = 'TooltipContent'

/**
 * Tip: the styled replacement for a native `title=` tooltip. Wraps one element
 * (it becomes the trigger through Base UI's `render`, so no extra DOM node):
 * `<Tip content="Zoom to it"><button …/></Tip>`. An empty `content` keeps the
 * same tree but disables the tooltip, so a conditional hint never remounts its
 * element. Line breaks in `content` are kept. A disabled shadcn Button has
 * pointer-events: none and shows no tip, as it showed no native title either.
 * For the full text of a truncated label, use TruncTip (below).
 * `hoverOnly`: no tip when the element gets focus, only on hover. For an
 * element that gets focus back when a dialog it opened closes (a thumbnail
 * opening a preview): the tip popped up over the page then, and swallowed
 * the next Escape meant for the dialog underneath. Its accessible name must
 * then say what the tip says.
 */
function Tip({
  content,
  children,
  side,
  delay,
  ref,
  hoverOnly,
  ...triggerProps
}: {
  content: React.ReactNode
  children: React.ReactElement
  side?: React.ComponentProps<typeof TooltipContent>['side']
  delay?: number
  ref?: React.Ref<HTMLElement>
  hoverOnly?: boolean
} & Omit<React.HTMLAttributes<HTMLElement>, 'content' | 'children'>) {
  const empty = content == null || content === false || content === ''
  // Props and ref given to the Tip itself (an outer Base UI trigger that
  // renders it, as in `<PopoverTrigger render={<Tip …><Button/></Tip>} />`)
  // are passed on to the element, merged with the tooltip's own: dropping them
  // left that popover or dialog unable to open.
  return (
    <Tooltip disabled={empty} onOpenChange={hoverOnly ? (open, details) => { if (open && details.reason === 'trigger-focus') details.cancel() } : undefined}>
      <TooltipTrigger delay={delay} ref={ref as React.Ref<HTMLButtonElement>} {...(triggerProps as React.ComponentProps<typeof TooltipTrigger>)} render={children} />
      {!empty && (
        <TooltipContent side={side}>
          <p className="whitespace-pre-line">{content}</p>
        </TooltipContent>
      )}
    </Tooltip>
  )
}

/** Whether `el` or an element inside it is cut off (truncate, line-clamp). */
function isClipped(el: HTMLElement): boolean {
  for (const e of [el, ...Array.from(el.querySelectorAll<HTMLElement>('*'))]) {
    if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) return true
  }
  return false
}

/**
 * TruncTip: the styled replacement for a native `title=` on a truncated
 * label. It opens only when it has something to add: the label is cut off
 * (truncate, line-clamp), or `content` is not in the label's own text (a
 * full name behind a short one, an email behind a name). Same API as Tip.
 */
function TruncTip({
  content,
  children,
  side,
  delay,
  ref: outerRef,
  ...triggerProps
}: {
  content: React.ReactNode
  children: React.ReactElement
  side?: React.ComponentProps<typeof TooltipContent>['side']
  delay?: number
  ref?: React.Ref<HTMLElement>
} & Omit<React.HTMLAttributes<HTMLElement>, 'content' | 'children'>) {
  const ref = React.useRef<HTMLElement | null>(null)
  // The element, for the clip test, and an outer trigger's ref (a Tip or a
  // popover trigger rendering this one), both.
  const setRef = React.useCallback((el: HTMLElement | null) => {
    ref.current = el
    if (typeof outerRef === 'function') outerRef(el)
    else if (outerRef) (outerRef as React.MutableRefObject<HTMLElement | null>).current = el
  }, [outerRef])
  const empty = content == null || content === false || content === ''
  return (
    <Tooltip
      disabled={empty}
      onOpenChange={(open, details) => {
        const el = ref.current
        if (!open || !el) return
        const adds = typeof content !== 'string' || !(el.textContent ?? '').includes(content.trim())
        if (!adds && !isClipped(el)) details.cancel()
      }}
    >
      <TooltipTrigger delay={delay} ref={setRef as React.Ref<HTMLButtonElement>} {...(triggerProps as React.ComponentProps<typeof TooltipTrigger>)} render={children} />
      {!empty && (
        <TooltipContent side={side}>
          <p className="whitespace-pre-line">{content}</p>
        </TooltipContent>
      )}
    </Tooltip>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, Tip, TruncTip }
