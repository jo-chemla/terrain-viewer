import type React from "react"
import { History, Mountain, Waves } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Card, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import type { AppMode } from "@/lib/settings-atoms"
import { modeShareUrl } from "@/lib/mode-share-url"

/** The address a mode's card links to: this page with `appMode` set to that
 *  mode, in the form the Share dialog hands out (the /historical/ and /rem/
 *  mode pages, `appMode=terrain` said in so many words). A middle-click,
 *  Ctrl/Cmd-click or "Open in new tab" opens the same view in that mode. */
function modeHref(mode: AppMode): string {
  if (typeof window === "undefined") return `?appMode=${mode}`
  const url = new URL(window.location.href)
  url.searchParams.set("appMode", mode)
  return modeShareUrl(url.toString())
}

/** A plain left click (no modifier) stays in the app; anything else is left
 *  to the browser, as on any link. */
function isPlainClick(e: React.MouseEvent) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
}

const MODES: { id: AppMode; label: string; description: string; icon: React.ComponentType<{ className?: string }> }[] = [
  {
    id: "terrain",
    label: "Terrain",
    description: "For micro-relief, feature extraction, and mapping — hillshade, relief visualization, lighting, contours and terrain analysis over an elevation source.",
    icon: Mountain,
  },
  {
    id: "historical",
    label: "Historical Imagery",
    description: "For comparing historical basemap sources via a timeline — a simplified 2D view with no elevation source.",
    icon: History,
  },
  {
    id: "rem",
    label: "River REM",
    description: "For floodplains — height above the river: the elevation minus the river's own slope, computed live, showing terraces, old channels and meander scars.",
    icon: Waves,
  },
]

export const ModePicker: React.FC<{
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: AppMode
  onSelect: (mode: AppMode) => void
}> = ({ open, onOpenChange, mode, onSelect }) => {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Choose a mode</DialogTitle>
          <DialogDescription>The app's meta mode — which toolset and sidebar layout are in play.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {MODES.map(({ id, label, description, icon: Icon }) => {
            const selected = mode === id
            return (
              <a
                key={id}
                href={modeHref(id)}
                aria-current={selected ? "true" : undefined}
                onClick={(e) => { if (!isPlainClick(e)) return; e.preventDefault(); onSelect(id) }}
                className="block rounded-xl text-inherit no-underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
              <Card
                className={cn(
                  "cursor-pointer py-4 gap-2 transition-colors hover:border-primary",
                  selected && "border-primary bg-primary",
                )}
              >
                <CardHeader className="flex flex-row items-center gap-3 px-4">
                  {/* CardTitle/CardDescription each carry their own hardcoded
                      text color class (text-card-foreground / text-muted-
                      foreground) at equal CSS specificity to a blanket
                      override on the Card itself — a tie Tailwind's generated
                      stylesheet doesn't reliably resolve in our favor (source
                      order, not DOM nesting, breaks the tie). Passing the
                      override directly as each element's own className
                      instead lets cn()'s twMerge drop the conflicting default
                      at the class-list level — no cascade ambiguity left to
                      resolve. */}
                  <Icon className={cn("h-5 w-5 shrink-0", selected ? "text-primary-foreground" : "text-muted-foreground")} />
                  <div className="space-y-1">
                    <CardTitle className={selected ? "text-primary-foreground" : undefined}>{label}</CardTitle>
                    <CardDescription className={selected ? "text-primary-foreground/80" : undefined}>{description}</CardDescription>
                  </div>
                </CardHeader>
              </Card>
              </a>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
