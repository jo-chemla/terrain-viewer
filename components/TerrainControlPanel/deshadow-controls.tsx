// "Remove terrain shadows" (beta), under the basemap picker: the switch, the
// sun the image was taken under (by hand, or estimated from the image), the
// sky light and the strength. The work is lib/deshadow-protocol.ts; the
// method and its limits are in docs/content/docs/features/shadow-removal.mdx.
import type React from "react"
import { useCallback, useState, useSyncExternalStore } from "react"
import type { MapRef } from "react-map-gl/maplibre"
import { Loader2, SunMedium } from "lucide-react"
import type { AppState, SetAppState } from "@/lib/app-state"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Tip } from "@/components/ui/tooltip"
import { SliderControl } from "./controls-components"
import { deshadowStatusStore, deshadowViewStore, type DeshadowView } from "@/lib/deshadow-protocol"
import { estimateSunForView } from "@/lib/deshadow-estimate"
import { SKY_MAX, SKY_MIN } from "@/lib/deshadow"

const REASONS: Record<NonNullable<DeshadowView["reason"]>, string> = {
  vector: "Not for a vector basemap: pick an imagery basemap.",
  none: "No basemap imagery in this view.",
  "no-tiles": "Not for this basemap: its tiles are read by a reader of its own (a COG or a TileJSON), not as plain tiles.",
  "no-dem": "Not with this terrain source: its elevations cannot be read in the browser.",
}

const dayOfYear = (ms: number) => { const d = new Date(ms); return Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000) }

export const DeshadowControls: React.FC<{ state: AppState; setState: SetAppState; mapRef: React.RefObject<MapRef | null> }> = ({ state, setState, mapRef }) => {
  const views = useSyncExternalStore(deshadowViewStore.subscribe, deshadowViewStore.getSnapshot)
  const status = useSyncExternalStore(deshadowStatusStore.subscribe, deshadowStatusStore.getSnapshot)
  const view: DeshadowView | undefined = views.A ?? Object.values(views)[0]
  const usable = !!view?.image && !!view?.dem
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const estimate = useCallback(async () => {
    const map = mapRef.current?.getMap()
    if (!map || !view?.image || !view.dem) return
    setBusy(true); setMessage(null)
    try {
      const b = map.getBounds()
      const out = await estimateSunForView({
        bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], zoom: map.getZoom(),
        image: view.image, dem: view.dem,
        ...(view.captureDayMs ? { dayOfYear: dayOfYear(view.captureDayMs) } : {}),
      })
      const e = out.estimate
      if (e.reason === "flat") { setMessage("Too little relief in this view to find the sun. Move to slopes, or set it by hand."); return }
      setState({ deshadow: true, deshadowAz: Math.round(e.azimuthDeg), deshadowAlt: Math.round(e.altitudeDeg), deshadowSky: e.sky })
      const where = `Sun at ${Math.round(e.azimuthDeg)}°, ${Math.round(e.altitudeDeg)}° high${view.captureDayMs ? ", on the sun's path of the image's day" : ""}`
      setMessage(e.confident
        ? `${where} (fit ${e.r.toFixed(2)}).`
        : `${where}, but no sun stands out (fit ${e.r.toFixed(2)}, next ${Math.max(0, e.runnerUpR).toFixed(2)}): a mosaic of several days, snow or forest. Check the result.`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [mapRef, view, setState])

  return (
    <div className="space-y-2 pt-1 min-w-0">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <Tip content="Divides the terrain's shading and cast shadows out of the imagery, with the view's elevations and the sun the image was taken under. Beta: one sun for the whole view, uneven on mosaics.">
          <Label htmlFor="deshadow-switch" className="flex-1 min-w-0 truncate text-sm cursor-pointer">
            Remove terrain shadows
            <span className="ml-1.5 rounded bg-muted px-1 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Beta</span>
          </Label>
        </Tip>
        <Switch
          id="deshadow-switch"
          checked={state.deshadow}
          onCheckedChange={(checked) => setState({ deshadow: checked })}
          className="h-5 w-9 shrink-0 bg-muted data-checked:bg-primary rounded-full p-1 cursor-pointer border-transparent"
        />
      </div>
      {state.deshadow && (
        <div className="space-y-2 pl-2.5 min-w-0">
          {!usable && view?.reason && <p className="text-xs text-amber-600 dark:text-amber-400 break-words">{REASONS[view.reason]}</p>}
          <SliderControl label="Strength" value={state.deshadowStrength * 100} onChange={(v) => setState({ deshadowStrength: v / 100 })} min={0} max={100} step={5} suffix="%" sliderId="deshadow-strength" />
          <SliderControl label="Sun azimuth" value={state.deshadowAz} onChange={(v) => setState({ deshadowAz: v })} min={0} max={359} step={1} suffix="°" sliderId="deshadow-az" />
          <SliderControl label="Sun altitude" value={state.deshadowAlt} onChange={(v) => setState({ deshadowAlt: v })} min={5} max={85} step={1} suffix="°" sliderId="deshadow-alt" />
          <SliderControl label="Sky light" value={state.deshadowSky} onChange={(v) => setState({ deshadowSky: v })} min={SKY_MIN} max={Math.min(1.5, SKY_MAX)} step={0.01} decimals={2} sliderId="deshadow-sky" />
          <Button variant="outline" size="sm" className="w-full min-w-0 cursor-pointer" disabled={busy || !usable} onClick={estimate}>
            {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <SunMedium className="h-4 w-4 shrink-0" />}
            <span className="truncate">Estimate from the image</span>
          </Button>
          {message && <p className="text-xs text-muted-foreground break-words">{message}</p>}
          {status.failed > 0 && (
            <p className="text-xs text-amber-600 dark:text-amber-400 break-words">
              {status.failed} tile{status.failed > 1 ? "s" : ""} could not be read by the page, so nothing is drawn there: the imagery server refuses cross-origin reads (no CORS header), or the network failed. Turn the removal off for this basemap.
            </p>
          )}
          {status.tiles > 0 && (
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {status.tiles} tile{status.tiles > 1 ? "s" : ""} corrected, {status.msPerTile.toFixed(1)} ms each
              {status.passed > 0 ? `; ${status.passed} as served (no elevation, or zoomed out)` : ""}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
