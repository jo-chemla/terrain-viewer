// The 3D landmark models on a poster. maplibre-landmarks (an npm dependency,
// not ours) draws them with three.js in MapLibre's own WebGL context: a layer
// is bound to one map (one three.js renderer per map, meshes and textures in
// its context), so the live layer cannot be moved to the print map. A second
// LandmarksLayer can be made there with the same options, and it lines up:
// the library draws with the matrices MapLibre hands to `render`
// (`defaultProjectionData.mainMatrix`, the projection matrix), not with its
// own reading of the camera, so a piece drawn off the centre of perspective
// is right. What the copy changes:
//
// - Which models. The library picks the models nearest to the centre of its
//   own map's view, which for a piece of a poster is not the screen's. The
//   copy is given the screen's models (the live layer's resident ones, at the
//   level of detail shown) and looks for no other.
// - Loading. A model is fetched, parsed and its shaders compiled outside
//   MapLibre's `idle`: `posterBusy` says so. The walls a model hides are found
//   as their tiles arrive, from a 100 ms timer, and the ground height under a
//   model is read again 150 ms after the terrain's tiles: the copy is held
//   busy for a moment after the print map's last tile.
//
// Private fields of maplibre-landmarks 0.6 are read (`landmarks.residency`,
// `placed`, `warming`), each checked: when one is missing no copy is offered
// and the poster's notice says the models are not printed.
import type { CustomLayerInterface, Map as MlMap } from "maplibre-gl"

type Wanted = { key: string; entry: unknown; lod: string }
type Residency = {
  models?: () => Wanted[]
  setWanted?: (wanted: Wanted[]) => void
  pending?: { size: number }
  resident?: { size: number }
}
type Module = {
  residency?: Residency
  placed?: { size: number }
  warming?: { size: number }
  replacement?: { refresh?: () => void }
  update?: (view: unknown) => void
  getAttribution?: () => string
}
type Printable = CustomLayerInterface & { posterBusy: () => boolean }

const moduleOf = (layer: object): Module | undefined => (layer as { landmarks?: Module }).landmarks

/** How long after the print map's last tile, or the last change to the
 *  models, the copy stays busy: the library's own timers (100 and 150 ms) and
 *  the frame that follows. */
const QUIET_MS = 450

/** The models the live layer shows, as the list its residency takes. */
function shownModels(live: object): Wanted[] | null {
  const residency = moduleOf(live)?.residency
  if (typeof residency?.models !== "function") return null
  try { return residency.models().map(({ key, entry, lod }) => ({ key, entry, lod })) } catch { return null }
}

/** Makes a live LandmarksLayer printable: gives it the `posterClone` the
 *  poster export looks for on a custom layer (lib/poster-render.ts). `make`
 *  builds a new layer with the live one's options (the same catalog fetch,
 *  the same walls to hide), without its callbacks. */
export function makeLandmarksPrintable(live: CustomLayerInterface, make: () => CustomLayerInterface): void {
  if (!shownModels(live)) return
  (live as unknown as { posterClone: () => Printable }).posterClone = () => {
    const wanted = shownModels(live) ?? []
    const copy = make() as Printable
    const module = moduleOf(copy)
    const residency = module?.residency
    let lastActivity = performance.now()
    const touch = () => { lastActivity = performance.now() }
    if (module && typeof residency?.setWanted === "function") {
      // The screen's models, whatever this map's own view would pick.
      module.update = () => {
        try { module.replacement?.refresh?.() } catch { /* the style is not there yet */ }
        residency.setWanted!(wanted)
        touch()
      }
      // No attribution of its own: the sheet's credits come from the live map.
      if (typeof module.getAttribution === "function") module.getAttribution = () => ""
    }
    const onAdd = copy.onAdd?.bind(copy)
    copy.onAdd = (map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) => {
      map.on("sourcedata", touch)
      map.on("terrain", touch)
      onAdd?.(map, gl as WebGL2RenderingContext)
    }
    let counted = -1
    copy.posterBusy = () => {
      if (!residency) return false
      const pending = residency.pending?.size ?? 0, resident = residency.resident?.size ?? 0
      const placed = module?.placed?.size ?? resident, warming = module?.warming?.size ?? 0
      // A model that arrived or was put in the scene since the last look.
      const count = resident * 1000 + placed
      if (count !== counted) { counted = count; touch() }
      if (pending > 0 || warming > 0 || placed < resident) return true
      return performance.now() - lastActivity < QUIET_MS
    }
    return copy
  }
}
