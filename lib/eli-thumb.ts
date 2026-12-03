// A thumbnail for an OSM Editor Layer Index entry. ELI has no picture field,
// so the layer's own imagery stands in: the one tile (or WMS tile-sized
// image) under the clicked point, at about the map's zoom, within the
// layer's zoom range. Lazy <img>s in the coverage list fetch it; a tile that
// fails hides the thumbnail. Pure, so lib/eli-thumb.test.ts runs it offline.
//
// The index's templates need no other placeholder: the package rewrites
// ELI's own ({zoom}, {switch:a,b,c}, {-y}, {proj}, {width}, {height},
// {bbox}) into MapLibre's on hydration. Over its 1,746 layers (checked
// 2026-12-04) the only ones left are {z} {x} {y} (868 layers),
// {bbox-epsg-3857} (869 WMS and WMTS) and {apikey} (5, keyed).

export interface EliThumbLayer {
  /** MapLibre tile templates (hydrated ELI layer): {z} {x} {y}, {bbox-epsg-3857}, {quadkey}. */
  tiles: string[]
  scheme?: "xyz" | "tms"
  minzoom?: number
  maxzoom?: number
  requiresKeys?: string[]
}

const R = 6378137
const quadkey = (z: number, x: number, y: number) => {
  let q = ""
  for (let i = z; i > 0; i--) {
    const m = 1 << (i - 1)
    q += String((x & m ? 1 : 0) + (y & m ? 2 : 0))
  }
  return q
}

/** The tile URL under (lng, lat) at the map's zoom less one (some context
 *  around the point), clamped to the layer's range; undefined when the layer
 *  needs a key or has a placeholder this cannot fill. A plain http address
 *  (70 layers) is asked over https: a browser upgrades an http picture on
 *  an https page anyway, and a server without https just fails the picture. */
export function eliTileThumb(layer: EliThumbLayer, lng: number, lat: number, mapZoom: number): string | undefined {
  const tpl = layer.tiles?.[0]?.replace(/^http:\/\//i, "https://")
  if (!tpl || layer.requiresKeys?.length || !/^https:\/\//i.test(tpl)) return undefined
  const lo = Math.max(0, layer.minzoom ?? 0), hi = Math.min(22, layer.maxzoom ?? 19)
  const z = Math.max(lo, Math.min(hi, Math.round(mapZoom) - 1))
  const n = 2 ** z
  const la = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)))
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * n)))
  const size = (2 * Math.PI * R) / n
  const bbox = [-Math.PI * R + x * size, Math.PI * R - (y + 1) * size, -Math.PI * R + (x + 1) * size, Math.PI * R - y * size].map((v) => v.toFixed(2)).join(",")
  const url = tpl
    .replace(/\{z\}/g, String(z)).replace(/\{x\}/g, String(x))
    .replace(/\{y\}/g, String(layer.scheme === "tms" ? n - 1 - y : y))
    .replace(/\{bbox-epsg-3857\}/g, bbox).replace(/\{quadkey\}/g, quadkey(z, x, y))
  return /\{[^}]*\}/.test(url) ? undefined : url
}

/** The thumbnails of these ELI layers at (lng, lat), by layer id: the
 *  layers' tile templates are in the index's detail shards, loaded here
 *  (once per continent, cached by the package). */
export async function eliThumbsAt(ids: string[], lng: number, lat: number, mapZoom: number): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!ids.length) return out
  const eli = await import("@osm-editor-kit/maplibre-editor-layer-index")
  const rows = ids.map((id) => eli.getLayer(id)).filter((r): r is NonNullable<typeof r> => !!r)
  await eli.ensureDetailsForLayers(rows)
  for (const r of rows) {
    const layer = eli.hydrateLayer(r)
    const url = layer && eliTileThumb(layer, lng, lat, mapZoom)
    if (url) out.set(r.id, url)
  }
  return out
}
