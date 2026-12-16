import type React from "react"
import { useEffect, useRef } from "react"
import { useAtom } from "jotai"
import { Pipette } from "lucide-react"
import type * as maplibregl from "maplibre-gl"
import type { MapMouseEvent } from "maplibre-gl"
import type { MapRef } from "react-map-gl/maplibre"
import type { AppState, SetAppState } from "@/lib/app-state"
import { hypsoRangePickAtom, type HypsoRangePick } from "@/lib/settings-atoms"
import { useViewMaps } from "@/lib/use-view-maps"
import { drawnElevationAt } from "@/lib/maplibre-internals"
import { queryTerrainElevationAtPoint } from "@/lib/elevation-query"
import { pickHypsoBound } from "@/lib/hypso-range-pick"
import { useToast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Tip } from "@/components/ui/tooltip"
import { track } from "@/lib/analytics"
import { cn } from "@/lib/utils"

// Elevation Color's range pickers: a button at each end of the slider, beside
// the end's own value, arms one click on the map; the elevation there becomes
// that bound and that end of the slider. One
// of the map's click tools (lib/map-click-tools.ts).

const LABEL: Record<HypsoRangePick, string> = {
  min: "Pick the minimum on the map",
  max: "Pick the maximum on the map",
  magnitude: "Pick the magnitude on the map",
}

export const HypsoRangePickButton: React.FC<{ bound: HypsoRangePick }> = ({ bound }) => {
  const [pick, setPick] = useAtom(hypsoRangePickAtom)
  const on = pick === bound
  return (
    <Tip content={on ? "Click the map to take its elevation there. Escape or click here to cancel" : LABEL[bound]}>
      <Button
        variant="ghost" size="icon" aria-label={LABEL[bound]} aria-pressed={on}
        onClick={() => setPick(on ? null : bound)}
        className={cn("h-6 w-6 shrink-0 cursor-pointer text-muted-foreground", on && "bg-primary/10 text-primary")}
      >
        <Pipette className="h-3 w-3" />
      </Button>
    </Tip>
  )
}

/** The click itself, on every view. Reads the decoded tile the colors are
 *  drawn from, so the bound matches the map in 2D and 3D and for any source. */
export function useHypsoRangePick({ state, setState, mapRef, viewMapRefs }: {
  state: AppState; setState: SetAppState; mapRef: React.RefObject<MapRef | null>; viewMapRefs?: React.RefObject<MapRef | null>[]
}) {
  const [pick, setPick] = useAtom(hypsoRangePickAtom)
  const maps = useViewMaps(mapRef, viewMapRefs)
  const toast = useToast()
  const live = useRef({ state, setState, toast })
  live.current = { state, setState, toast }

  // The section shows nothing when the colors are off: no pick is left armed.
  const usable = state.showColorRelief && state.colorRamp !== "custom"
  useEffect(() => { if (!usable) setPick(null) }, [usable, setPick])
  useEffect(() => () => setPick(null), [setPick])

  useEffect(() => {
    if (!pick) return
    const onClick = (e: MapMouseEvent) => {
      const { state: s, setState: set, toast: say } = live.current
      const map = e.target as maplibregl.Map
      const { lng, lat } = e.lngLat
      const v = drawnElevationAt(map, lng, lat) ?? queryTerrainElevationAtPoint(map, lng, lat, s.exaggeration || 1)
      if (v === null) {
        say({ key: "hypso-range-pick-no-tile", tone: "warn", title: "No elevation there yet", body: "The terrain tile under the click has not loaded. Wait a moment, then click again." })
        return
      }
      // A range that follows the view would overwrite the pick at once.
      set({ ...pickHypsoBound(s, pick, v), customHypsoMinMax: true, hypsoAutoRange: false })
      track("viz-hypso-range-pick", { bound: pick })
      setPick(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPick(null) }
    for (const map of maps) { map.on("click", onClick); map.getContainer().classList.add("elevation-picker-active") }
    window.addEventListener("keydown", onKey)
    return () => {
      for (const map of maps) { map.off("click", onClick); map.getContainer().classList.remove("elevation-picker-active") }
      window.removeEventListener("keydown", onKey)
    }
  }, [pick, maps, setPick])
}
