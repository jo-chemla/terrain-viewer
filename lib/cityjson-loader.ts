// The tiles of a "cityjson" vector overlay over the view, fetched and
// converted to roof parts (lib/cityjson.ts), for the GeoJSON source the
// renderer (components/LayersAndSources/VectorOverlayLayers.tsx) draws with
// the overlays' fill-extrusion layers. Imported on demand: it brings proj4
// and, for a tile index, loaders.gl's FlatGeobuf reader.
//
// Three kinds of address (cityJsonAddressKind):
//   template  {z}/{x}/{y} CityJSON tiles at one zoom (the entry's maxzoom,
//             16 by default): Urbs's tiles over Lyon
//   index     a FlatGeobuf of tile boxes, each with the address of its
//             CityJSON (3DBAG's tile_index.fgb, the `cj_download` field),
//             boxes in the entry's `crs`
//   file      one CityJSON or CityJSONSeq file, read whole (roofer's output)
//
// A tile is fetched once and kept (the last CACHE_TILES); the view draws at
// most `maxTiles` of them, nearest its center first, and nothing under the
// entry's minzoom (a whole city of LoD2 roofs is hundreds of megabytes).
import proj4 from "proj4"
import type { Feature, FeatureCollection, Polygon } from "geojson"
import type { VectorSourceEntry } from "./source-schema"
import {
  CITYJSON_PROJ_DEFS, cityJsonAddressKind, cityJsonCrs, cityJsonToGeoJSON, indexTilesOver, mercatorToLonLat, parseCityJsonText, tilesOver,
  type CityJsonIndexTile, type Projector,
} from "./cityjson"
import { projDef } from "./output-crs"

export interface CityJsonView { bounds: [number, number, number, number]; center: [number, number]; zoom: number }

const CACHE_TILES = 48
const DEFAULT_TILE_ZOOM = 16
const DEFAULT_MINZOOM = 15
const EMPTY: FeatureCollection<Polygon> = { type: "FeatureCollection", features: [] }

async function defOf(epsg: number): Promise<string> {
  return CITYJSON_PROJ_DEFS[epsg] ?? (await projDef(epsg))
}

/** (x, y) in `epsg` to lon/lat. */
async function projectorTo4326(epsg: number): Promise<Projector> {
  if (epsg === 3857 || epsg === 900913) return mercatorToLonLat
  if (epsg === 4326 || epsg === 4258 || epsg === 4979) return (x, y) => [x, y]
  const p = proj4(await defOf(epsg), "EPSG:4326")
  return (x, y) => p.forward([x, y]) as [number, number]
}

/** The bytes as text, gunzipped when the host sent a .gz without saying so. */
async function textOf(res: Response): Promise<string> {
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf[0] === 0x1f && buf[1] === 0x8b && typeof DecompressionStream !== "undefined") {
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
  }
  return new TextDecoder().decode(buf)
}

export class CityJsonSource {
  private readonly kind: ReturnType<typeof cityJsonAddressKind>
  private readonly tiles = new Map<string, Promise<Feature<Polygon>[]>>()
  private index: Promise<CityJsonIndexTile[]> | null = null
  private generation = 0
  private warned = new Set<string>()

  constructor(private readonly entry: VectorSourceEntry, private readonly url: string) {
    this.kind = cityJsonAddressKind(url)
  }

  /** Features of one CityJSON address, converted; [] for an empty tile. */
  private tile(url: string): Promise<Feature<Polygon>[]> {
    let p = this.tiles.get(url)
    if (p) {
      // Most recently used last.
      this.tiles.delete(url); this.tiles.set(url, p)
      return p
    }
    p = (async () => {
      const res = await fetch(url)
      // Outside the data a tile server answers 204 or 404 (or `{}`, Urbs).
      if (res.status === 204 || res.status === 404) return []
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await textOf(res)
      if (text.trim().length <= 2) return []
      const parsed = parseCityJsonText(text)
      const epsg = cityJsonCrs(parsed.header, this.entry.crs)
      if (!epsg) throw new Error("the file states no coordinate reference system (metadata.referenceSystem); set the source's EPSG code")
      return cityJsonToGeoJSON(parsed, await projectorTo4326(epsg)).features
    })()
    p.catch((e) => {
      this.tiles.delete(url)
      const msg = e instanceof Error ? e.message : String(e)
      if (!this.warned.has(msg)) { this.warned.add(msg); console.warn(`[cityjson overlay] ${this.entry.id}: ${url}: ${msg}`) }
    })
    this.tiles.set(url, p)
    while (this.tiles.size > CACHE_TILES) this.tiles.delete(this.tiles.keys().next().value!)
    return p
  }

  /** The tile index: the boxes and addresses of its features. */
  private loadIndex(): Promise<CityJsonIndexTile[]> {
    return (this.index ??= (async () => {
      const [{ parse }, { FlatGeobufLoader }] = await Promise.all([import("@loaders.gl/core"), import("@loaders.gl/flatgeobuf")])
      const res = await fetch(this.url)
      if (!res.ok) throw new Error(`tile index: HTTP ${res.status}`)
      const table = await parse(await res.arrayBuffer(), FlatGeobufLoader, { flatgeobuf: { shape: "geojson-table" }, gis: { reproject: false } } as Record<string, unknown>) as { features?: { geometry?: { coordinates?: unknown }; properties?: Record<string, unknown> }[] }
      const out: CityJsonIndexTile[] = []
      for (const f of table.features ?? []) {
        const props = f.properties ?? {}
        const url = typeof props.cj_download === "string" ? props.cj_download : Object.values(props).find((v): v is string => typeof v === "string" && /^https?:\/\//.test(v))
        if (!url) continue
        let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
        const walk = (c: unknown) => {
          if (Array.isArray(c) && typeof c[0] === "number") { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1] as number); n = Math.max(n, c[1] as number) }
          else if (Array.isArray(c)) c.forEach(walk)
        }
        walk(f.geometry?.coordinates)
        if (Number.isFinite(w)) out.push({ bbox: [w, s, e, n], url })
      }
      return out
    })().catch((e) => { this.index = null; throw e }))
  }

  /** The addresses to draw for a view, nearest its center first. */
  private async addressesFor(view: CityJsonView): Promise<string[]> {
    if (this.kind === "file") return [this.url]
    if (view.zoom < (this.entry.minzoom ?? DEFAULT_MINZOOM)) return []
    if (this.kind === "template") {
      const z = this.entry.maxzoom ?? DEFAULT_TILE_ZOOM
      return tilesOver(view.bounds, view.center, z, this.entry.maxTiles ?? 12)
        .map(([tz, x, y]) => this.url.replace("{z}", String(tz)).replace("{x}", String(x)).replace("{y}", String(y)))
    }
    const tiles = await this.loadIndex()
    // The view's box in the index's CRS: its corners and edge middles.
    const epsg = this.entry.crs ?? 4326
    const toIndex = epsg === 4326 ? null : proj4("EPSG:4326", await defOf(epsg))
    const [w, s, e, n] = view.bounds
    const pts: [number, number][] = [[w, s], [e, s], [e, n], [w, n], [(w + e) / 2, s], [(w + e) / 2, n], [w, (s + n) / 2], [e, (s + n) / 2]]
    const xy = pts.map((p) => (toIndex ? (toIndex.forward(p) as [number, number]) : p)).filter((p) => p.every(Number.isFinite))
    if (!xy.length) return []
    const box: [number, number, number, number] = [Math.min(...xy.map((p) => p[0])), Math.min(...xy.map((p) => p[1])), Math.max(...xy.map((p) => p[0])), Math.max(...xy.map((p) => p[1]))]
    const c = toIndex ? (toIndex.forward(view.center) as [number, number]) : view.center
    return indexTilesOver(tiles, box, c, this.entry.maxTiles ?? 6).map((t) => t.url)
  }

  /** The roof parts over a view: `onData` is called with what has loaded so
   *  far, again as each tile arrives, never for a view a later call replaced. */
  async view(view: CityJsonView, onData: (fc: FeatureCollection<Polygon>) => void): Promise<void> {
    const gen = ++this.generation
    let addresses: string[]
    try { addresses = await this.addressesFor(view) } catch (e) {
      console.warn(`[cityjson overlay] ${this.entry.id}: ${e instanceof Error ? e.message : e}`)
      return
    }
    if (gen !== this.generation) return
    if (!addresses.length) { onData(EMPTY); return }
    const loaded = new Map<string, Feature<Polygon>[]>()
    // One setData for tiles arriving together (all the cached ones at once).
    let queued = false
    const emit = () => { if (!queued) { queued = true; setTimeout(() => { queued = false; flush() }, 30) } }
    const flush = () => {
      if (gen !== this.generation) return
      const seen = new Set<string>()
      const features: Feature<Polygon>[] = []
      // In view order: a building cut by a tile line is kept once.
      for (const a of addresses) for (const f of loaded.get(a) ?? []) {
        const key = `${f.properties!.part}#${f.properties!.surface}`
        if (seen.has(key)) continue
        seen.add(key); features.push(f)
      }
      onData({ type: "FeatureCollection", features })
    }
    // What is cached shows at once; the rest as it comes.
    await Promise.all(addresses.map((a) => this.tile(a).then((fs) => { loaded.set(a, fs); emit() }, () => {})))
  }
}
