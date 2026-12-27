// Custom layers across a lost WebGL context (the browser's graphics process
// restarted, the GPU ran out of memory, a laptop woke up on another card).
//
// What MapLibre 6.13 does (Map._contextLost / _contextRestored): on loss it
// destroys its painter, keeps a serialized copy of the style, warns for each
// custom layer ("cannot be restored after WebGL context loss") and drops the
// style, without calling the layers' `onRemove`; on restore it sets the saved
// style again (sources and layers added at runtime included, custom layers
// not: they are not part of a serialized style), builds a new painter and
// fires `webglcontextrestored`. The context object is the same before and
// after, but every program, buffer, texture and framebuffer made before the
// loss is dead: used again, it draws garbage ("object does not belong to
// this context"). A layer instance put back as it was (what the wrappers'
// `styledata` handlers did) therefore drew a broken picture.
//
// So each wrapper of a custom layer of ours releases its instance when the
// context is lost and makes a new one, which builds its GL objects in the
// restored context when it is added. `lost` runs in the capture phase of the
// canvas' own event, before MapLibre's handler: the style is still there, so
// the layer can be removed the ordinary way (`map.removeLayer`, which calls
// `onRemove`; on a lost context every GL call is a silent no-op), and
// MapLibre then finds no custom layer to warn about.
import type { Map as MlMap } from "maplibre-gl"

/** Whether the map's WebGL context is lost right now. */
export function isContextLost(map: MlMap): boolean {
  try {
    const canvas = map.getCanvas()
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null
    return !!gl?.isContextLost()
  } catch { return false }
}

/** Calls `lost` when the map's context is lost (the style still in place:
 *  remove the custom layer and drop its instance there) and `restored` once
 *  MapLibre has put its style and painter back (add a new instance there).
 *  Returns what stops watching. */
export function onContextLoss(map: MlMap, handlers: { lost: () => void; restored: () => void }): () => void {
  const canvas = map.getCanvas()
  const onLost = () => { try { handlers.lost() } catch (error) { console.warn("[webgl] a custom layer could not be released on context loss:", error) } }
  const onRestored = () => { try { handlers.restored() } catch (error) { console.warn("[webgl] a custom layer could not be rebuilt after context loss:", error) } }
  canvas.addEventListener("webglcontextlost", onLost, true)
  map.on("webglcontextrestored", onRestored)
  return () => {
    canvas.removeEventListener("webglcontextlost", onLost, true)
    map.off("webglcontextrestored", onRestored)
  }
}

/** Rebuilds the map's 3D terrain after each restored context. MapLibre 6.13
 *  keeps its `Terrain` object across the loss: built on the destroyed painter,
 *  with framebuffers and a render-to-texture of the dead context, it is what
 *  the new painter then draws with (seen: the whole 3D view one flat colour
 *  after a restore, with no custom layer on). A terrain made again on the new
 *  painter (`setTerrain(null)`, then the same options) draws as before. Once
 *  per restore, never in a loop: setTerrain drops the terrain's tile cache.
 *  Returns what stops it. */
export function rebuildTerrainOnContextRestore(map: MlMap): () => void {
  let pending: (() => void) | null = null
  const stopPending = () => { if (pending) { map.off("sourcedata", pending); pending = null } }
  const onRestored = () => {
    stopPending()
    const options = map.getTerrain()
    if (!options) return
    let cleared = false
    const again = () => {
      try {
        if (!map.getSource(options.source)) return false
        if (!cleared) { map.setTerrain(null); cleared = true }
        map.setTerrain(options)
        return true
      } catch { return false }
    }
    if (again()) return
    // The style or the terrain's source is not back yet: as its data arrives.
    pending = () => { if (again()) stopPending() }
    map.on("sourcedata", pending)
  }
  map.on("webglcontextrestored", onRestored)
  return () => { stopPending(); map.off("webglcontextrestored", onRestored) }
}
