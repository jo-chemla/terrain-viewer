// "Remove terrain shadows" (beta) and "Sharpen imagery", under the basemap
// picker: the switch, what is shown (the corrected image, the modelled light,
// the image as served), the sun the image was taken under (by hand, or
// estimated from the image), and under a fold the method, the strength and
// the sky light. The work is lib/deshadow-protocol.ts; the method and its
// limits are in docs/content/docs/features/shadow-removal.mdx.
import type React from "react"
import { useCallback, useState, useSyncExternalStore } from "react"
import type { MapRef } from "react-map-gl/maplibre"
import { ChevronDown, Loader2, SunMedium } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { AppState, SetAppState } from "@/lib/app-state"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Tip } from "@/components/ui/tooltip"
import { SegmentedToggle, SliderControl, type SegmentedOption } from "./controls-components"
import { DESHADOW_DETAIL_MAX, deshadowStatusStore, deshadowViewStore, type DeshadowShow, type DeshadowView } from "@/lib/deshadow-protocol"
import { estimateSunForView } from "@/lib/deshadow-estimate"
import { patchPlace, SKY_MAX, SKY_MIN, STRENGTH_MAX, sunAtTime, sunSeparationDeg, type DeshadowMethod } from "@/lib/deshadow"

const SHOW_OPTIONS: SegmentedOption<DeshadowShow>[] = [
  { value: "corrected", label: "Corrected", tooltip: "The image with the terrain's light taken out." },
  { value: "light", label: "Light model", tooltip: "The light the terrain gets from this sun: grey by incidence (flat ground is mid grey), dark blue where the sun does not reach (a cast shadow, or a slope turned away). Where the blue matches the image's shadows, the sun is right." },
  { value: "original", label: "Original", tooltip: "The image as served." },
]
const METHOD_LABELS: Record<DeshadowMethod, string> = {
  c: "Ratio with sky light (default)",
  ratio: "Plain ratio, with a floor",
  log: "Brightness only (log subtract)",
  full: "Full lift, no guard",
}
const METHOD_NOTES: Record<DeshadowMethod, string> = {
  c: "Divides each colour by the light, sun plus sky. Dark pixels are guarded.",
  ratio: "Divides by the sun's light alone, never by less than the floor (the sky light setting).",
  log: "Takes the light's log from the brightness's log: one gain for the three colours, so the hue is kept.",
  full: "The default without its guards: shows what the image holds in its shadows, noise and colour casts included.",
}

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
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const estimate = useCallback(async () => {
    const map = mapRef.current?.getMap()
    if (!map || !view?.image || !view.dem) return
    // The image's own metadata first: its sun, or its time (then the sun is
    // computed for the view's centre). No search, and no image read.
    if (view.captureSun || view.captureTimeMs) {
      const c = map.getCenter()
      const sun = view.captureSun ?? sunAtTime(c.lat, c.lng, view.captureTimeMs!)
      if (sun.altitudeDeg >= 5) {
        setState({ deshadow: true, deshadowAz: Math.round(sun.azimuthDeg) % 360, deshadowAlt: Math.round(sun.altitudeDeg) })
        setMessage(`Sun at ${Math.round(sun.azimuthDeg) % 360}°, ${Math.round(sun.altitudeDeg)}° high, ${view.captureSun ? "from the image's metadata" : `from the image's acquisition time (${new Date(view.captureTimeMs!).toISOString().slice(0, 16).replace("T", " ")} UTC)`}. Sky light is not in the metadata: adjust it under Method and strength.`)
        return
      }
    }
    setBusy(true); setMessage(null)
    try {
      const b = map.getBounds()
      const request = { bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as [number, number, number, number], zoom: map.getZoom(), image: view.image, dem: view.dem }
      let e = (await estimateSunForView({ ...request, ...(view.captureDayMs ? { dayOfYear: dayOfYear(view.captureDayMs) } : {}) })).estimate
      if (e.reason === "flat") { setMessage("Too little relief in this view to find the sun. Move to slopes, or set it by hand."); return }
      // A basemap's date is not always the day of the image under the view (a
      // mosaic, a date read at another place): when a sun off that day's path
      // fits the image clearly better, it is the one kept.
      let offDay: { dayR: number } | null = null
      if (view.captureDayMs) {
        const free = (await estimateSunForView(request)).estimate
        if (free.reason !== "flat" && free.r - e.r > 0.1 && sunSeparationDeg(free, e) > 12) { offDay = { dayR: e.r }; e = free }
      }
      setState({ deshadow: true, deshadowAz: Math.round(e.azimuthDeg), deshadowAlt: Math.round(e.altitudeDeg), deshadowSky: e.sky })
      const where = `Sun at ${Math.round(e.azimuthDeg)}°, ${Math.round(e.altitudeDeg)}° high${view.captureDayMs && !offDay ? ", on the sun's path of the image's day" : ""}`
      const day = view.captureDayMs ? new Date(view.captureDayMs).toISOString().slice(0, 10) : ""
      // How well the altitude is held, and the other images of a mosaic.
      const held = e.altitudeSpan && e.altitudeSpan[1] > e.altitudeSpan[0] ? `, altitude between ${Math.round(e.altitudeSpan[0])}° and ${Math.round(e.altitudeSpan[1])}°` : ""
      const others = (e.patches ?? []).slice(1)
      const mosaic = others.length
        ? ` This view holds ${others.length + 1} images taken under different suns: the ${others.map((p) => `${patchPlace(p.box)} part (about ${Math.round(p.share * 100)} % of the slopes) has its sun at ${Math.round(p.azimuthDeg)}°, ${Math.round(p.altitudeDeg)}° high`).join(", the ")}. One sun is applied to the whole view, so that part is corrected for the wrong sun: move the view onto one image, or set that sun by hand to correct that part.`
        : ""
      setMessage((offDay
        ? `${where} (fit ${e.r.toFixed(2)}${held}). The image does not fit its stated day, ${day} (fit ${offDay.dayR.toFixed(2)} on that day's path): the date may be another image's.`
        : e.confident
          ? `${where} (fit ${e.r.toFixed(2)}${held}).`
          : `${where}, but no sun stands out (fit ${e.r.toFixed(2)}, next ${Math.max(0, e.runnerUpR).toFixed(2)}): a mosaic of several days, snow or forest. Check the result.`) + mosaic)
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
          <div className="flex items-center justify-between gap-2 min-w-0">
            <Label className="text-sm shrink-0">Show</Label>
            <SegmentedToggle value={state.deshadowShow} onChange={(v) => setState({ deshadowShow: v })} options={SHOW_OPTIONS} className="min-w-0" />
          </div>
          <SliderControl label="Sun azimuth" value={state.deshadowAz} onChange={(v) => setState({ deshadowAz: v })} min={0} max={359} step={1} suffix="°" sliderId="deshadow-az" />
          <SliderControl label="Sun altitude" value={state.deshadowAlt} onChange={(v) => setState({ deshadowAlt: v })} min={5} max={85} step={1} suffix="°" sliderId="deshadow-alt" />
          <Button variant="outline" size="sm" className="w-full min-w-0 cursor-pointer" disabled={busy || !usable} onClick={estimate}>
            {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <SunMedium className="h-4 w-4 shrink-0" />}
            <span className="truncate">{view?.captureSun || view?.captureTimeMs ? "Sun from the image's metadata" : view?.captureDayMs ? "Estimate on the image's day" : "Estimate from the image"}</span>
          </Button>
          {message && <p className="text-xs text-muted-foreground break-words">{message}</p>}
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger className="flex items-center justify-between w-full py-0.5 text-sm font-medium cursor-pointer">
              Method and strength<ChevronDown className={`h-4 w-4 transition-transform ${advancedOpen ? "rotate-180" : ""}`} />
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 pt-1 min-w-0">
              <Select value={state.deshadowMethod} onValueChange={(v) => v && setState({ deshadowMethod: v as DeshadowMethod })} items={METHOD_LABELS}>
                <SelectTrigger id="deshadow-method" className="h-8 text-xs w-full min-w-0 cursor-pointer"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(METHOD_LABELS) as DeshadowMethod[]).map((m) => <SelectItem key={m} value={m}>{METHOD_LABELS[m]}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground break-words">{METHOD_NOTES[state.deshadowMethod]}</p>
              <SliderControl label="Strength" value={state.deshadowStrength * 100} onChange={(v) => setState({ deshadowStrength: v / 100 })} min={0} max={STRENGTH_MAX * 100} step={5} suffix="%" sliderId="deshadow-strength" />
              <SliderControl label={state.deshadowMethod === "ratio" ? "Floor" : "Sky light"} value={state.deshadowSky} onChange={(v) => setState({ deshadowSky: v })} min={SKY_MIN} max={Math.min(1.5, SKY_MAX)} step={0.01} decimals={2} sliderId="deshadow-sky" />
              <Tip content="Zooms added to the finest zoom the light is computed at. Each one halves its cell and the distance a shadow is followed: raise it for buildings in a surface model, leave it at 0 for mountains.">
                <div><SliderControl label="Shadow detail" value={state.deshadowDetail} onChange={(v) => setState({ deshadowDetail: v })} min={0} max={DESHADOW_DETAIL_MAX} step={1} sliderId="deshadow-detail" /></div>
              </Tip>
              <div className="flex items-center justify-between gap-2 min-w-0">
                <Tip content="Stands OpenStreetMap's buildings (their height, or their floors) on the elevations before the light is computed, so their cast shadows are removed too. For a bare-earth terrain source; a surface model (DSM) already holds them. Raise the shadow detail with it.">
                  <Label htmlFor="deshadow-buildings" className="flex-1 min-w-0 truncate text-sm cursor-pointer">Add OSM building heights</Label>
                </Tip>
                <Switch
                  id="deshadow-buildings"
                  checked={state.deshadowBuildings}
                  onCheckedChange={(checked) => setState({ deshadowBuildings: checked })}
                  className="h-5 w-9 shrink-0 bg-muted data-checked:bg-primary rounded-full p-1 cursor-pointer border-transparent"
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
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
      <div className="flex items-center justify-between gap-2 min-w-0">
        <Tip content="An unsharp mask on the imagery basemap: fine detail stands out more. It also sharpens noise and compression blocks.">
          <Label htmlFor="sharpen-switch" className="flex-1 min-w-0 truncate text-sm cursor-pointer">Sharpen imagery</Label>
        </Tip>
        <Switch
          id="sharpen-switch"
          checked={state.sharpen}
          onCheckedChange={(checked) => setState({ sharpen: checked })}
          className="h-5 w-9 shrink-0 bg-muted data-checked:bg-primary rounded-full p-1 cursor-pointer border-transparent"
        />
      </div>
      {state.sharpen && (
        <div className="space-y-2 pl-2.5 min-w-0">
          {!view?.image && view?.reason && view.reason !== "no-dem" && <p className="text-xs text-amber-600 dark:text-amber-400 break-words">{REASONS[view.reason]}</p>}
          <SliderControl label="Amount" value={state.sharpenAmount * 100} onChange={(v) => setState({ sharpenAmount: v / 100 })} min={0} max={300} step={10} suffix="%" sliderId="sharpen-amount" />
          <SliderControl label="Radius" value={state.sharpenRadius} onChange={(v) => setState({ sharpenRadius: v })} min={0.5} max={4} step={0.1} decimals={1} suffix=" px" sliderId="sharpen-radius" />
        </div>
      )}
    </div>
  )
}
