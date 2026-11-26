// The blend mode of one overlay (MapLibre's native layer blending, see
// lib/layer-blend.ts). Two shapes over one list: a labelled select for a
// settings popover, and an icon button with a menu for a list row, beside
// the opacity pill. Both render nothing when the installed MapLibre has no
// blending, so callers need no version check.
import type React from "react"
import { Blend } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { BLEND_HINTS, blendLabel, rasterBlendModes, vectorBlendModes } from "@/lib/layer-blend"

type Props = {
  /** Which list of modes: a vector overlay's (fills and lines) or a raster's. */
  kind: "vector" | "raster"
  /** The saved mode; undefined and unknown values read as "normal". */
  value: string | undefined
  /** "normal" is reported as undefined, so nothing is stored for the default. */
  onChange: (mode: string | undefined) => void
  disabled?: boolean
  /** Why it is disabled, as the hover text. */
  disabledTitle?: string
}

const modesOf = (kind: Props["kind"]) => (kind === "raster" ? rasterBlendModes() : vectorBlendModes())
const current = (modes: string[], value: string | undefined) => (value && modes.includes(value) ? value : "normal")

/** "Blend" with a select, for a settings popover row. */
export const LayerBlendSelect: React.FC<Props & { label?: string; labelClassName?: string }> = ({ kind, value, onChange, disabled, disabledTitle, label = "Blend", labelClassName }) => {
  const modes = modesOf(kind)
  if (modes.length < 2) return null
  const items = Object.fromEntries(modes.map((m) => [m, blendLabel(m)]))
  return (
    <div className="flex items-center gap-2 min-w-0" title={disabled ? disabledTitle : "How this overlay mixes with the map under it"}>
      <span className={cn("text-muted-foreground shrink-0 w-16", labelClassName)}>{label}</span>
      <Select value={current(modes, value)} items={items} disabled={disabled} onValueChange={(v) => v && onChange(v === "normal" ? undefined : (v as string))}>
        <SelectTrigger className="h-7 flex-1 min-w-0 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          {modes.map((m) => <SelectItem key={m} value={m} title={BLEND_HINTS[m]}>{blendLabel(m)}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

/** An icon button with the modes in a menu, for a list row; tinted when a
 *  mode other than "normal" is on. */
export const LayerBlendButton: React.FC<Props & { className?: string }> = ({ kind, value, onChange, disabled, disabledTitle, className }) => {
  const modes = modesOf(kind)
  if (modes.length < 2) return null
  const mode = current(modes, value)
  const title = disabled && disabledTitle ? disabledTitle : `Blend mode: ${blendLabel(mode)}`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button variant="ghost" size="icon" className={cn("h-7 w-7 shrink-0 cursor-pointer", mode !== "normal" && "bg-primary/15 text-primary", className)} title={title} aria-label={title}>
            <Blend className="h-3.5 w-3.5" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)]">
        {/* A plain heading: Base UI's group label needs a group around it. */}
        <div className="px-2 py-1.5 text-xs text-muted-foreground">Blend with the map under it</div>
        <DropdownMenuRadioGroup value={mode} onValueChange={(v) => onChange(v === "normal" ? undefined : (v as string))}>
          {modes.map((m) => <DropdownMenuRadioItem key={m} value={m} title={BLEND_HINTS[m]} className="cursor-pointer">{blendLabel(m)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
