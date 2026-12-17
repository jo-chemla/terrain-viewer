// The "Landmarks" group of the Bring Your Own Data section, right under the
// Vector overlays: 3D landmark models, roofs and trees drawn by the
// maplibre-landmarks library (components/LayersAndSources/LandmarksLayers.tsx).
// A sibling of the vector overlays because it is vector data drawn over the
// map (catalogs of models, Overture, Protomaps), not a shading of the terrain
// like the Lighting Effects. Every setting is in the URL.
import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { ChevronDown, ExternalLink, Landmark } from "lucide-react"
import { cn } from "@/lib/utils"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Tip } from "@/components/ui/tooltip"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { byodLandmarksOpenAtom, customVectorSourcesAtom, landmarkModelsAtom, landmarksOtherBuildingsAtom, osmBuildings3dAtom, protomapsKeyAtom } from "@/lib/settings-atoms"
import { findVectorSource } from "@/lib/vector-sources"
import { withFlagOn } from "@/lib/parent-auto-on"
import { VIEW_IDS } from "@/lib/grid-layouts"
import { LANDMARK_SOURCES, LANDMARK_SOURCE_IDS, landmarkSourceOf } from "@/lib/landmark-sources"
import { LANDMARKS_MIN_ZOOM } from "@/components/LayersAndSources/LandmarksLayers"
import { GroupHeading, PasswordInput, SliderControl } from "./controls-components"
import { BuildingDefaultHeightSlider } from "./building-default-height"

const SEASONS = {
  sun: "Season of the sun date",
  today: "Season of today",
  spring: "Spring",
  summer: "Summer",
  autumn: "Autumn",
  winter: "Winter",
} as const
const THEMES = { day: "Day", dawn: "Dawn", dusk: "Dusk", night: "Night" } as const
const ROOF_STYLES = { real: "Real roof shapes", inferred: "Real + inferred (guessed)", flat: "Flat" } as const

/** A 3D buildings layer drawn under the Landmarks roofs, with the way to turn it off. */
type OtherBuildings = { key: string; name: string; off?: () => void }

/** The other 3D buildings of every view, by what draws them: a vector overlay (its source is
 *  vector-overlay-<id>, a companion part ends in --<n>), OSM 3D buildings (ofm-liberty-), or
 *  any other extrusion layer, named by its id and with no switch. */
function useOtherBuildings(state: AppState, setState: SetAppState): OtherBuildings[] {
  const perView = useAtomValue(landmarksOtherBuildingsAtom)
  const customs = useAtomValue(customVectorSourcesAtom)
  const setOsm3d = useSetAtom(osmBuildings3dAtom)
  const out = new Map<string, OtherBuildings>()
  for (const { layer, source } of Object.values(perView).flat()) {
    const overlay = /^vector-overlay-(.+?)(--\d+)?$/.exec(source)?.[1]
      ?? (layer.startsWith("vector-overlay-") ? findOverlayByLayer(layer, state) : undefined)
    if (overlay) {
      const removeIt = () => {
        const updates: Record<string, string[]> = {}
        for (const v of VIEW_IDS) {
          const field = v === "A" ? "vectorOverlayIds" : `vectorOverlayIds${v}`
          const ids: string[] = stateField<string[]>(state, field) ?? []
          if (ids.includes(overlay)) updates[field] = ids.filter((x) => x !== overlay)
        }
        setState(updates)
      }
      out.set(`overlay:${overlay}`, { key: `overlay:${overlay}`, name: findVectorSource(overlay, customs)?.name ?? overlay, off: removeIt })
    } else if (layer.startsWith("ofm-liberty-")) {
      out.set("osm", { key: "osm", name: "OSM 3D buildings", off: () => setOsm3d(false) })
    } else {
      out.set(layer, { key: layer, name: layer })
    }
  }
  return [...out.values()]
}

/** The switched-on overlay whose layer ids start with vector-overlay-<id>- (a style overlay
 *  names its own sources). */
function findOverlayByLayer(layer: string, state: AppState): string | undefined {
  const ids = new Set<string>(VIEW_IDS.flatMap((v) => stateField<string[]>(state, v === "A" ? "vectorOverlayIds" : `vectorOverlayIds${v}`) ?? []))
  return [...ids].sort((a, b) => b.length - a.length).find((id) => layer.startsWith(`vector-overlay-${id}-`))
}

const Row: React.FC<{ id: string; label: string; tip: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }> = ({ id, label, tip, checked, disabled, onChange }) => (
  <div className="flex items-center justify-between gap-2 min-w-0">
    <Tip content={tip}><Label htmlFor={id} className={cn("text-sm min-w-0 truncate", disabled && "opacity-50")}>{label}</Label></Tip>
    <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} className="cursor-pointer" />
  </div>
)

export const LandmarksSection: React.FC<{ state: AppState; setState: SetAppState }> = ({ state, setState }) => {
  const [open, setOpen] = useAtom(byodLandmarksOpenAtom)
  const [protomapsKey, setProtomapsKey] = useAtom(protomapsKeyAtom)
  const perView = useAtomValue(landmarkModelsAtom)
  const on = !!state.showLandmarks
  // One list for every view: the same model shown in two views is listed once.
  const models = [...new Map(Object.values(perView).flat().map((m) => [m.id, m])).values()]
  const others = useOtherBuildings(state, setState)
  // The controls show while Landmarks is off too; changing one turns it on
  // (the parent auto-on rule, lib/parent-auto-on.ts).
  const setSub: SetAppState = (u) => setState(withFlagOn(state, u, "showLandmarks"))

  return (
    <div className="space-y-2 pt-2 mt-2 border-t">
      <div className="flex items-center gap-1 w-full min-w-0">
        <button type="button" className="flex items-center gap-1 flex-1 min-w-0 cursor-pointer text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", !open && "-rotate-90")} />
          <Landmark className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <GroupHeading>Landmarks</GroupHeading>
        </button>
        <Tip content="3D landmark models, roof shapes and trees, drawn with three.js (loaded when first turned on)">
          <Switch aria-label="Show landmarks" checked={on} onCheckedChange={(v) => setState({ showLandmarks: v })} className="cursor-pointer" />
        </Tip>
      </div>
      {open && (
        <div className="space-y-2 pl-1">
          <Row id="landmarks-models" label="Landmark models" checked={state.landmarksModels} onChange={(v) => setSub({ landmarksModels: v })}
            tip="3D models of famous buildings and bridges from open catalogs, merged: a building that two of them have is drawn once. Shown from zoom 15, the nearest to the center of the view. Each hides the Overture buildings under it." />
          {state.landmarksModels && (
            <div className="space-y-1.5 pl-3 border-l ml-1">
              {LANDMARK_SOURCES.map((s) => {
                const checked = state.landmarksSources.includes(s.id)
                return (
                  <div key={s.id} className="flex items-center gap-2 min-w-0">
                    <Checkbox id={`landmarks-source-${s.id}`} checked={checked} className="cursor-pointer"
                      onCheckedChange={(v) => setSub({ landmarksSources: LANDMARK_SOURCE_IDS.filter((id) => (id === s.id ? !!v : state.landmarksSources.includes(id))) })} />
                    <Tip content={`${s.about}. ${s.licence}.`}><Label htmlFor={`landmarks-source-${s.id}`} className="text-xs min-w-0 truncate cursor-pointer">{s.name}</Label></Tip>
                    <Tip content={s.page}><a href={s.url} target="_blank" rel="noopener noreferrer" aria-label={`${s.name}: ${s.page} (opens in a new tab)`}
                      className="ml-auto h-6 w-6 shrink-0 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"><ExternalLink className="h-3.5 w-3.5" aria-hidden /></a></Tip>
                  </div>
                )
              })}
              {!state.landmarksSources.length && <p className="text-[11px] text-muted-foreground">No catalog checked: no models.</p>}
            </div>
          )}
          <Row id="landmarks-roofs" label="Buildings (Overture)" checked={state.landmarksRoofs} onChange={(v) => setSub({ landmarksRoofs: v })}
            tip="Overture's buildings extruded by their height (else floors × 3 m, else the height when unknown below). From zoom 15; heavy tiles in dense cities." />
          {state.landmarksRoofs && (
            <div className="space-y-2 pl-3 border-l ml-1">
              {others.map((o) => (
                <p key={o.key} className="text-[11px] text-amber-700 dark:text-amber-400 break-words">
                  {o.name} is also on: buildings are drawn twice.
                  {o.off && <>{" "}<button type="button" className="underline cursor-pointer" onClick={o.off}>Turn it off</button></>}
                </p>
              ))}
              <div className="flex items-center gap-2 min-w-0">
                <Label className="text-sm shrink-0">Roofs</Label>
                <Select value={state.landmarksRoofStyle} items={ROOF_STYLES} onValueChange={(v) => v && setSub({ landmarksRoofStyle: v })}>
                  <Tip content="Real: the roof shape (gabled, hipped, mansard, dome, onion …) and roof color Overture has from OpenStreetMap's roof:shape. Few buildings have one: in Paris, 4 % of OpenStreetMap's buildings and 40 % of its building parts; the others stay flat. Real + inferred: the same, and a guessed shape on the others (houses and churches gabled, blocks of 4 to 9 floors mansard, lower buildings hipped, towers, industry and large footprints flat): not data, a guess. Flat: every building flat-topped.">
                    <SelectTrigger id="landmarks-roof-style" className="h-7 flex-1 min-w-0 text-xs cursor-pointer"><SelectValue /></SelectTrigger>
                  </Tip>
                  <SelectContent>
                    {Object.entries(ROOF_STYLES).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {state.landmarksRoofStyle === "inferred" && (
                <p className="text-[11px] text-muted-foreground break-words">Inferred roofs are guessed from each building's class, floors and footprint, not mapped: right for a Paris block or a house, wrong often enough elsewhere.</p>
              )}
              <Row id="landmarks-facades" label="Facade colors" checked={state.landmarksFacades} onChange={(v) => setSub({ landmarksFacades: v })}
                tip="Paint the walls in Overture's facade color or material, toned down." />
              <BuildingDefaultHeightSlider sliderId="landmarks-default-height" />
            </div>
          )}
          <Row id="landmarks-trees" label="Trees" checked={state.landmarksTrees} onChange={(v) => setSub({ landmarksTrees: v })}
            tip="Trees mapped in OpenStreetMap, plus trees scattered in parks and woods. From Protomaps tiles with a Protomaps API key, else from Overture's base theme (keyless, the same mapped trees; heavier tiles in dense cities)." />
          {state.landmarksTrees && (
            <div className="space-y-2 pl-1">
              {!protomapsKey && (
                <div className="space-y-1">
                  <Label htmlFor="landmarks-protomaps-key" className="text-xs">Protomaps API key (optional)</Label>
                  <PasswordInput id="landmarks-protomaps-key" value={protomapsKey} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProtomapsKey(e.target.value)} className="h-8 text-xs cursor-text" />
                  <p className="text-[11px] text-muted-foreground break-words">
                    Without a key the trees come from Overture's tiles (keyless, heavier: about 4 MB a tile in central Paris). With one, from Protomaps' lighter tiles. A free key is at{" "}
                    <a href="https://protomaps.com/account" target="_blank" rel="noopener noreferrer" className="underline">protomaps.com/account</a>; it stays in this browser (also in Settings, API keys).
                  </p>
                </div>
              )}
              <div className="flex items-center gap-2 min-w-0">
                <Label className="text-sm shrink-0">Season</Label>
                <Select value={state.landmarksSeason} items={SEASONS} onValueChange={(v) => v && setSub({ landmarksSeason: v })}>
                  <Tip content="Sun date: the day of year of the light (Light Direction, date and time), at the map's latitude. Today: today's date. Leaves turn in autumn and fall in winter.">
                    <SelectTrigger id="landmarks-season" className="h-7 flex-1 min-w-0 text-xs cursor-pointer"><SelectValue /></SelectTrigger>
                  </Tip>
                  <SelectContent>
                    {Object.entries(SEASONS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <SliderControl label="Tree density" sliderId="landmarks-tree-density" value={state.landmarksTreeDensity} onChange={(v) => setSub({ landmarksTreeDensity: v })} min={0} max={1} step={0.05} decimals={2} />
            </div>
          )}
          <div className="flex items-center gap-2 min-w-0">
            <Label className="text-sm shrink-0">Lights</Label>
            <Select value={state.landmarksTheme} items={THEMES} onValueChange={(v) => v && setSub({ landmarksTheme: v })}>
              <Tip content="Lights and palettes of the models, roofs and trees">
                <SelectTrigger id="landmarks-theme" className="h-7 flex-1 min-w-0 text-xs cursor-pointer"><SelectValue /></SelectTrigger>
              </Tip>
              <SelectContent>
                {Object.entries(THEMES).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {(state.zoom ?? 0) < LANDMARKS_MIN_ZOOM ? (
            <p className="text-[11px] text-muted-foreground">Drawn from zoom {LANDMARKS_MIN_ZOOM}: zoom in, and tilt the map to see them in 3D.</p>
          ) : state.landmarksModels && (
            <p className="text-[11px] text-muted-foreground break-words">
              {models.length ? `In view: ${models.slice(0, 12).map((m) => m.name).join(", ")}${models.length > 12 ? ` and ${models.length - 12} more` : ""}` : "No landmark model in view."}
            </p>
          )}
          <p className="text-[10px] text-muted-foreground break-words">
            <a href="https://github.com/am2222/maplibre-landmarks" target="_blank" rel="noopener noreferrer" className="underline">maplibre-landmarks</a> (MIT, experimental)
            {/* The catalogs of the models in view; all of those checked while there are none. */}
            {LANDMARK_SOURCES.filter((s) => (models.length ? models.some((m) => landmarkSourceOf(m.id) === s) : state.landmarksModels && state.landmarksSources.includes(s.id))).map((s) => (
              <span key={s.id}> · <a href={s.url} target="_blank" rel="noopener noreferrer" className="underline">{s.name}</a> <a href={s.licenceUrl} target="_blank" rel="noopener noreferrer" className="underline">{s.licence}</a></span>
            ))}
            {" "}· positions © OpenStreetMap, ODbL
          </p>
        </div>
      )}
    </div>
  )
}
