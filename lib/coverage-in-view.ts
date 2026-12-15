// What the drawn coverage overlays hold for the current view, ranked by how
// well each footprint matches it: CoverageOverlayLayer (view A) publishes the
// list, the Sources Coverage section shows it live, grouped like the overlay
// tree, and the click modal sorts by the same score.
import { atom } from "jotai"
import { area, bboxClip, booleanPointInPolygon, bboxPolygon, featureCollection, polygon, union } from "@turf/turf"
import type { Feature, Geometry, MultiPolygon, Polygon } from "geojson"
import { bboxOutline, type Outline } from "./item-footprint"
import { NATIONAL_LIDAR_LEAVES, OVERLAY_COLORS } from "./coverage-overlays"

export type ViewBbox = [number, number, number, number]

export interface OverlapStats {
  /** Share of the view the footprint covers, 0-1. */
  cover: number
  /** Share of the footprint inside the view, 0-1. */
  inView: number
  /** Intersection over union with the view: 1 for a footprint the size and
   *  place of the view, near 0 for a world map or a speck. The ranking key. */
  iou: number
  atCentre: boolean
}

export function overlapStats(geometry: Geometry | null | undefined, view: ViewBbox, centre: [number, number]): OverlapStats | null {
  if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) return null
  const f: Feature<Polygon | MultiPolygon> = { type: "Feature", geometry, properties: {} }
  const total = area(f)
  if (!(total > 0)) return null
  const viewArea = area(bboxPolygon(view))
  const inter = area(bboxClip(f, view))
  return {
    cover: Math.min(1, inter / viewArea),
    inView: Math.min(1, inter / total),
    iou: inter / (total + viewArea - inter),
    atCentre: inter > 0 && booleanPointInPolygon(centre, f),
  }
}

// A capture's tiles overlap (neighbouring strips of one pass): added up they
// would cover more than they do, so they are merged once per outline.
const merged = new WeakMap<Outline, Polygon | MultiPolygon>()
function mergedOutline(o: Outline): Polygon | MultiPolygon {
  if (o.type === "Polygon" || o.coordinates.length > 200) return o
  let m = merged.get(o)
  if (!m) {
    try { m = union(featureCollection(o.coordinates.map((c) => polygon(c))))?.geometry ?? o } catch { m = o }
    merged.set(o, m)
  }
  return m
}
const NOT_IN_VIEW: OverlapStats = { cover: 0, inView: 0, iou: 0, atCentre: false }
/** The same for a catalog item: by its own outline when it has one, else by
 *  its bounds. The bounds alone answer for an item out of the view, and tell
 *  which side of the antimeridian it is written on. */
export function itemOverlapStats(bounds: ViewBbox, footprint: Outline | null | undefined, view: ViewBbox, centre: [number, number]): OverlapStats | null {
  const k = [0, -360, 360].find((k) => bounds[0] <= view[2] + k && bounds[2] >= view[0] + k && bounds[1] <= view[3] && bounds[3] >= view[1])
  if (k === undefined) return NOT_IN_VIEW
  return overlapStats(footprint ? mergedOutline(footprint) : bboxOutline(bounds), [view[0] + k, view[1], view[2] + k, view[3]], [centre[0] + k, centre[1]])
}

/** A share as the lists print it: "100%", "<1%", "37%". */
export const overlapPct = (v: number): string => (v >= 0.995 ? "100%" : v <= 0 ? "0%" : v < 0.01 ? "<1%" : `${Math.round(v * 100)}%`)

/** "covers 80% of the view" / "12% of it in view": the more telling half. */
export function overlapLabel(s: OverlapStats): string {
  const pct = overlapPct
  // The ranking key first (intersection over union with the view).
  return `IoU ${pct(s.iou)} · ${s.cover >= s.inView ? `covers ${pct(s.cover)} of the view` : `${pct(s.inView)} of it in view, ${pct(s.cover)} of the view`}`
}

export interface CoverageInViewItem {
  /** The overlay leaf it was drawn for (lib:..., qmsAll, mapterhorn...). */
  leaf: string
  label: string
  detail: string
  url?: string
  /** What "Use as" puts on the map (coverageUseRequestAtom). */
  overlay?: string
  useAs?: "terrain" | "basemap" | "overlay"
  needsKey?: boolean
  /** A picture of the item (an Allmaps map's IIIF thumbnail). */
  thumb?: string
  gsdM: number
  stats: OverlapStats
}

export const coverageInViewAtom = atom<{ items: CoverageInViewItem[]; at: number } | null>(null)

/** The overlay tree's group for a leaf id, for headings and colours. */
export function coverageGroupOfLeaf(leaf: string): { key: string; label: string; color: string } {
  if (leaf === "mapterhorn") return { key: "mapterhorn", label: "Mapterhorn", color: OVERLAY_COLORS.mapterhorn }
  if (leaf.startsWith("lib:")) return { key: "library", label: "Terrain library", color: OVERLAY_COLORS.library }
  if (leaf.startsWith("terrain:")) return { key: "yourTerrain", label: "Your terrain sources", color: OVERLAY_COLORS.yours }
  if (leaf.startsWith("basemap:")) return { key: "yourBasemaps", label: "Your basemaps", color: OVERLAY_COLORS.yourBasemaps }
  if (leaf.startsWith("blib:")) return { key: "basemapLibrary", label: "Basemap library", color: OVERLAY_COLORS.basemapLibrary }
  if (leaf.startsWith("eli:")) return { key: "eli", label: "OSM Editor Layer Index", color: OVERLAY_COLORS.eli }
  if (leaf === "qmsAll" || leaf.startsWith("qms:")) return { key: "qms", label: "NextGIS QMS", color: OVERLAY_COLORS.qms }
  if (leaf.startsWith("allmaps")) return { key: "allmaps", label: "Old maps (Allmaps)", color: OVERLAY_COLORS.allmaps }
  if (leaf === "otRaster" || leaf === "otPointCloud") return { key: "opentopo", label: "OpenTopography", color: OVERLAY_COLORS.otRaster }
  if (leaf === "3dtiledCities" || leaf.startsWith("3dtiled")) return { key: "tiled3d", label: "3DTiled aggregates", color: OVERLAY_COLORS.tiled3d }
  if (leaf.startsWith("natl-")) return { key: "nationalLidar", label: "National LiDAR programmes", color: NATIONAL_LIDAR_LEAVES[0].color }
  return { key: "sources3d", label: "3D and LiDAR coverage", color: OVERLAY_COLORS.bing3d }
}

/** A short prefix naming the index or library a hit comes from, for the
 *  hover box, the click list and the search results ("FLAI · …",
 *  "Terrain library · …"); empty when the label names it already. */
export function coverageSourcePrefix(overlay: string | undefined, label: string): string {
  if (!overlay) return ""
  const p = overlay === "mapterhorn" ? "Mapterhorn"
    : overlay.startsWith("lib:") ? "Terrain library" : overlay.startsWith("blib:") ? "Basemap library"
    : overlay.startsWith("terrain:") ? "Your terrain" : overlay.startsWith("basemap:") ? "Your basemaps"
    : overlay.startsWith("eli:") ? "ELI" : overlay.startsWith("qms:") ? "QMS" : overlay.startsWith("allmaps:") ? "Allmaps"
    : overlay === "flai" ? "FLAI" : overlay === "gliht" || overlay.startsWith("gliht:") ? "G-LiHT" : overlay === "brazilLidar" ? "NASA Brazil LiDAR" : overlay === "bing3d" ? "Bing 3D" : overlay === "google3d" ? "Google 3D" : overlay === "esri3d" ? "Esri mesh" : overlay.startsWith("3dtiled") ? "3DTiled"
    : overlay === "otRaster" || overlay === "otPointCloud" ? "OpenTopography"
    : overlay.startsWith("natl-") ? (NATIONAL_LIDAR_LEAVES.find((l) => l.id === overlay)?.label.split(":")[0] ?? "National LiDAR")
 : ""
  if (!p || label.toLowerCase().startsWith(p.toLowerCase())) return ""
  return `${p} · `
}

/** Highest overlap first; resolution breaks ties, finest first. */
export const byOverlap = (a: { stats?: OverlapStats | null; gsdM: number }, b: { stats?: OverlapStats | null; gsdM: number }) =>
  (b.stats?.iou ?? -1) - (a.stats?.iou ?? -1) || (a.gsdM === b.gsdM ? 0 : a.gsdM - b.gsdM)
