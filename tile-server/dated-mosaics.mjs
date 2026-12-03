// The app's two dated mosaics whose tiles are not a plain address, as
// readers of raster.mjs (2026-12-02):
//
//   pcmosaic://<collection>/{z}/{x}/{y}?from=YYYY-MM-DD&to=YYYY-MM-DD
//       Microsoft Planetary Computer's on-the-fly mosaics (the Historical ·
//       Global catalogs cat-nat-mspc-landsat and cat-nat-mspc-s2). The app's
//       own reader (lib/pc-mosaic.ts fetchPcMosaicTile, bundled into
//       generated/app-lib.mjs) does it all: it registers the window's
//       search once (POST /mosaic/register, the search id kept per window
//       and cloud threshold), then fetches the tile at 10 % cloud, else
//       60 %. Planetary Computer's data API reads and signs the COGs itself:
//       no SAS token on this route.
//
//   stacday://<catalog>/{z}/{x}/{y}?date=YYYY-MM-DD
//       A STAC catalog's day (stac-oam, stac-maxar, stac-vantor, stac-noaa,
//       stac-pc-s2): the items acquired that UTC day over the tile, found by
//       the app's own search (lib/stac-dated.ts searchStacItems, grouped by
//       day with groupStacItemsByDay, so the same asset and the same items
//       as the timeline), each COG read by Range in its own CRS
//       (raster.mjs's GeoTIFF reader) and composited, finest GSD on top.
//       Planetary Computer's hrefs are signed with its SAS token, fetched per
//       collection (ensurePcToken). One search serves every tile of a zoom-10
//       cell (about 40 km): it is the slow part, a second or two.
//
// Both read the app's code from generated/app-lib.mjs and take raster.mjs's
// helpers as a deps object (no import cycle).

const appLib = () => import("./generated/app-lib.mjs")

/** A pcmosaic:// address, parsed; null when it is not one. */
export function parsePcMosaic(url) {
  const m = /^pcmosaic:\/\/([a-z0-9-]+)\/\{z\}\/\{x\}\/\{y\}\?from=(\d{4}-\d{2}-\d{2})&to=(\d{4}-\d{2}-\d{2})$/.exec(String(url ?? ""))
  return m ? { collection: m[1], from: m[2], to: m[3] } : null
}

/** A stacday:// address, parsed; null when it is not one. */
export function parseStacDay(url) {
  const m = /^stacday:\/\/([a-z0-9-]+)\/\{z\}\/\{x\}\/\{y\}\?date=(\d{4}-\d{2}-\d{2})$/.exec(String(url ?? ""))
  return m ? { catalog: m[1], date: m[2], dayMs: Date.parse(`${m[2]}T00:00:00Z`) } : null
}

export const stacDayUrl = (catalog, dayMs) => `stacday://${catalog}/{z}/{x}/{y}?date=${new Date(dayMs).toISOString().slice(0, 10)}`

/** Planetary Computer's mosaic as a Web Mercator pyramid, the collection's
 *  zooms (Landsat 8 to 13, Sentinel-2 9 to 15; below, the API answers
 *  nothing). */
export async function pcMosaicReader(url, { gridReader, xyzMatrices }) {
  const p = parsePcMosaic(url)
  if (!p) throw Object.assign(new Error("a Planetary Computer mosaic is pcmosaic://<collection>/{z}/{x}/{y}?from=YYYY-MM-DD&to=YYYY-MM-DD"), { status: 400 })
  const A = await appLib()
  const spec = A.PC_COLLECTIONS[p.collection]
  if (!spec) throw Object.assign(new Error(`no Planetary Computer collection ${p.collection}: ${Object.keys(A.PC_COLLECTIONS).join(", ")}`), { status: 400 })
  return gridReader("EPSG:3857", xyzMatrices(spec.minzoom, spec.maxzoom, 256, async (z, x, y) => {
    const bytes = await A.fetchPcMosaicTile(`pcmosaic://${p.collection}/${z}/${x}/${y}?from=${p.from}&to=${p.to}`, AbortSignal.timeout(30000))
    return bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
  }))
}

const tileLngLat = (z, x, y) => {
  const n = 2 ** z
  const lat = (r) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * r) / n))) * 180) / Math.PI
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)]
}
const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]

/** The zoom of the cell one search covers. */
export const STAC_CELL_ZOOM = 10
const daySearches = new Map()

/** The items of a catalog's day over a zoom-10 cell (or the tile, coarser),
 *  kept: [{ href (signed), bbox, gsd }]. */
async function dayItems(A, cfg, dayMs, z, x, y) {
  const k = Math.max(0, z - STAC_CELL_ZOOM), cz = z - k, cx = x >> k, cy = y >> k
  const key = `${cfg.id}|${dayMs}|${cz}/${cx}/${cy}`
  let p = daySearches.get(key)
  if (!p) {
    p = (async () => {
      const searched = tileLngLat(cz, cx, cy)
      const items = await A.searchStacItems(cfg, searched, { range: [dayMs, dayMs + 86_399_999], maxItems: cfg.maxItems, signal: AbortSignal.timeout(30000) })
      const day = A.groupStacItemsByDay(items, searched, cfg.assetKeys).find((d) => d.dayMs === dayMs)
      if (!day) return []
      if (cfg.signing === "planetary-computer") await Promise.all([...new Set(day.items.map((i) => i.collection).filter(Boolean))].map((c) => A.ensurePcToken(c)))
      return day.items.map((it) => ({ href: A.stacItemHref(cfg, it), bbox: it.bbox, gsd: it.gsd ?? Infinity })).filter((it) => it.href)
    })()
    p.catch(() => daySearches.delete(key))
    daySearches.set(key, p)
    if (daySearches.size > 512) daySearches.delete(daySearches.keys().next().value)
  }
  return p
}

/** A STAC catalog's day as a reader that draws its own tiles (`tileRgba`,
 *  which raster.mjs's retileRgba calls instead of `read`). */
export async function stacDayReader(url, { readerOf, retileRgba }) {
  const p = parseStacDay(url)
  if (!p) throw Object.assign(new Error("a STAC day is stacday://<catalog>/{z}/{x}/{y}?date=YYYY-MM-DD"), { status: 400 })
  const A = await appLib()
  const cfg = A.STAC_DATED_CATALOGS.find((c) => c.id === p.catalog)
  if (!cfg) throw Object.assign(new Error(`no STAC catalog ${p.catalog}: ${A.STAC_DATED_CATALOGS.map((c) => c.id).join(", ")}`), { status: 400 })
  return {
    srs: "EPSG:3857",
    async tileRgba(z, x, y, size) {
      // Below zoom 6 a tile spans hundreds of COGs: nothing.
      if (z < 6) return null
      const tile = tileLngLat(z, x, y)
      const items = (await dayItems(A, cfg, p.dayMs, z, x, y)).filter((it) => overlaps(it.bbox, tile))
      if (!items.length) return null
      // Coarsest first, finest drawn last (on top); at most 12 COGs a tile.
      items.sort((a, b) => b.gsd - a.gsd)
      const layers = await Promise.all(items.slice(-12).map(async (it) => {
        try { return await retileRgba(await readerOf({ type: "cog", url: it.href }), z, x, y, size) } catch { return null }
      }))
      let out = null
      for (const px of layers) {
        if (!px) continue
        if (!out) { out = px; continue }
        for (let i = 0; i < px.length; i += 4) {
          const a = px[i + 3] / 255
          if (!a) continue
          for (let c = 0; c < 3; c++) out[i + c] = px[i + c] * a + out[i + c] * (1 - a)
          out[i + 3] = Math.max(out[i + 3], px[i + 3])
        }
      }
      return out
    },
    read() { return null },
  }
}
