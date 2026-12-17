// Which landmark models the camera can see, and how finely they are worth loading.
//
// maplibre-landmarks picks models by the rectangle of longitudes and latitudes around the view,
// padded by up to 5 km, then the 48 nearest to its center, and takes the detailed version of all of
// them from one map zoom. Tilted over Midtown or Paris, half to two thirds of those (2026-12-17)
// stood beside or behind the camera: downloaded, parsed and kept for nothing. Here the camera's own
// pyramid decides, and a far model keeps its light version.
//
//   node scripts/test-lib.mjs lib/landmark-view.test.ts
import type { Map as MapLibreMap } from "maplibre-gl"

type LngLat = [number, number]
export interface CameraPose { center: LngLat; zoom: number; pitch: number; bearing: number; roll: number; /** Vertical, degrees. */ fov: number; width: number; height: number; padding: { left: number; right: number; top: number; bottom: number } }

const RAD = Math.PI / 180
const EARTH_M = 40075016.686
const M_PER_DEG = EARTH_M / 360
/** Taken as tall as the tallest model drawn: a tower's top shows long after its foot left the screen. */
const TALLEST_M = 330
/** Loaded this share of the screen before it comes in. */
const MARGIN = 0.15

export interface ModelView { visible(bounds: [number, number, number, number]): boolean; /** The map zoom at which a model in the middle of the screen looks as large as this one does here. */ apparentZoom(anchor: LngLat): number }

export function modelView(p: CameraPose): ModelView {
  const [lng0, lat0] = p.center, cosLat = Math.cos(lat0 * RAD)
  const metersPerPx = (EARTH_M * cosLat) / (512 * 2 ** p.zoom)
  const focalPx = (p.height / 2) / Math.tan((p.fov * RAD) / 2)
  const distance = focalPx * metersPerPx
  const sb = Math.sin(p.bearing * RAD), cb = Math.cos(p.bearing * RAD), sp = Math.sin(p.pitch * RAD), cp = Math.cos(p.pitch * RAD)
  // East, north, up. The camera looks along `forward` at the center.
  const forward = [sb * sp, cb * sp, -cp], right = [cb, -sb, 0], up = [sb * cp, cb * cp, sp]
  const eye = forward.map((v) => -v * distance)
  const local = ([lng, lat]: LngLat, h: number) => [(((lng - lng0 + 540) % 360) - 180) * M_PER_DEG * cosLat - eye[0], (lat - lat0) * M_PER_DEG - eye[1], h - eye[2]]
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  // Where the center stands on screen: shifted by the padding (the sidebar).
  const cx = (p.width + p.padding.left - p.padding.right) / 2, cy = (p.height + p.padding.top - p.padding.bottom) / 2
  const mx = p.width * MARGIN, my = p.height * MARGIN
  const sides = { left: (cx + mx) / focalPx, right: (p.width - cx + mx) / focalPx, top: (cy + my) / focalPx, bottom: (p.height - cy + my) / focalPx }
  return {
    visible([w, s, e, n]) {
      // A rolled camera: not worked out, everything the library asks for is taken.
      if (p.roll) return true
      let behind = 0, left = 0, rightOf = 0, above = 0, below = 0
      for (const corner of [[w, s], [e, s], [w, n], [e, n]] as LngLat[]) for (const h of [0, TALLEST_M]) {
        const v = local(corner, h), z = dot(v, forward), x = dot(v, right), y = dot(v, up)
        if (z <= 0) behind++
        if (x < -sides.left * z) left++
        if (x > sides.right * z) rightOf++
        if (y > sides.top * z) above++
        if (y < -sides.bottom * z) below++
      }
      // Out when one side of the pyramid has all eight corners on its far side.
      return ![behind, left, rightOf, above, below].includes(8)
    },
    apparentZoom: (anchor) => p.zoom + Math.log2(distance / Math.max(1, Math.hypot(...local(anchor, 0)))),
  }
}

export function cameraPose(map: MapLibreMap): CameraPose {
  const c = map.getCenter().wrap(), { clientWidth, clientHeight } = map.getContainer(), pad = map.getPadding()
  return {
    center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), roll: map.getRoll(), fov: map.getVerticalFieldOfView(),
    width: clientWidth, height: clientHeight, padding: { left: pad.left ?? 0, right: pad.right ?? 0, top: pad.top ?? 0, bottom: pad.bottom ?? 0 },
  }
}

export interface WantedModel { key: string; lod: "low" | "detail"; entry: { anchor: LngLat; bounds: [number, number, number, number]; detailZoom: number } }

/** Zoom levels a detailed model may lose before it goes back to the light one: no flipping at the limit. */
const KEEP_DETAIL = 0.4

/** The models to load, from those the library asks for (nearest first): in sight, `max` at most, fine only when near. */
export function modelsInSight<T extends WantedModel>(wanted: readonly T[], view: ModelView, max: number, detailed: ReadonlySet<string>): T[] {
  const out: T[] = []
  for (const w of wanted) {
    if (out.length >= max) break
    if (!view.visible(w.entry.bounds)) continue
    const fine = w.lod === "detail" && view.apparentZoom(w.entry.anchor) >= w.entry.detailZoom - (detailed.has(w.key) ? KEEP_DETAIL : 0)
    out.push(w.lod === "detail" && !fine ? { ...w, lod: "low" } : w)
  }
  return out
}
