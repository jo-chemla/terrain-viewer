// LERC tiles as terrain: the ArcGIS tiled elevation services (Esri's World
// Elevation 3D, the USGS 3DEP ImageServers) serve LERC-compressed float
// rasters, one per tile of the Web Mercator pyramid.
//
//   import { lercDem } from "@iconem/maplibre-dem-formats/lerc"
//   const esri = lercDem(maplibregl, {
//     url: "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer/tile/{z}/{y}/{x}",
//     wasmUrl,  // where your bundler serves lerc's wasm file (see the README)
//     maxzoom: 16,
//   })
//   map.addSource("dem", esri.source)
//
// The decoder (64 kB) and its wasm file (117 kB) are loaded on the first
// tile, not when this module is imported.
import type { decode as LercDecode } from "lerc"
import { createFormat, TileNotFound, type DemFormat, type ElevationRaster, type FormatOptions, type MapLibreProtocols } from "./format.ts"
import { terrariumPixelsHolesAtZero } from "./terrarium.ts"

let lercReady: Promise<typeof LercDecode> | null = null
/** The LERC decoder, loaded once for the page: every tile awaits the same
 *  promise. `wasmUrl` is where `lerc/lerc-wasm.wasm` is served (only the
 *  first call's counts); without it the decoder looks beside its own
 *  script, which a bundler usually breaks. */
export function loadLerc(wasmUrl?: string): Promise<typeof LercDecode> {
  if (!lercReady) {
    lercReady = import("lerc")
      .then(async (m) => { if (!m.isLoaded()) await m.load(wasmUrl ? { locateFile: () => wasmUrl } : undefined); return m.decode })
      .catch((e) => { lercReady = null; throw e })
  }
  return lercReady
}

/** A decoded LERC tile as heights. ArcGIS elevation tiles are 257 x 257: one
 *  more row and column, shared with the next tile, dropped here. A masked
 *  pixel, a value that is not a number or the tile's own no-data value is a
 *  hole, written 0 m. */
export function lercRaster(lerc: ReturnType<typeof LercDecode>): ElevationRaster {
  const { width: srcW, height: srcH } = lerc
  const pixels = lerc.pixels[0] as ArrayLike<number>
  // The band mask is per-band; `mask` is the shared one. Either may be absent,
  // which means every pixel is valid.
  const mask = lerc.bandMasks?.[0] ?? lerc.mask ?? null
  const noDataValue = lerc.noDataValues?.[0] ?? null
  const size = srcW === srcH && srcW === 257 ? 256 : Math.min(srcW, srcH)
  // Whole numbers of 32 bits and doubles do not fit a Float32 exactly.
  const wide = pixels instanceof Float64Array || pixels instanceof Int32Array || pixels instanceof Uint32Array
  const data = wide ? new Float64Array(size * size) : new Float32Array(size * size)
  let hole: Uint8Array | undefined
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const src = row * srcW + col, dst = row * size + col
      const elevation = pixels[src]
      if ((mask ? mask[src] === 0 : false) || !Number.isFinite(elevation) || (noDataValue !== null && elevation === noDataValue)) {
        (hole ??= new Uint8Array(size * size))[dst] = 1
      } else data[dst] = elevation
    }
  }
  return hole ? { data, width: size, height: size, hole } : { data, width: size, height: size }
}

/** Fetches and decodes one LERC tile. A tile the service does not have (404,
 *  or the short JSON error ArcGIS sends with a 200) throws TileNotFound. */
export async function fetchLercTile(url: string, options: { wasmUrl?: string; signal?: AbortSignal } = {}): Promise<ElevationRaster> {
  const decode = await loadLerc(options.wasmUrl)
  const response = await fetch(url, { signal: options.signal })
  if (response.status === 404) throw new TileNotFound(url)
  if (!response.ok) throw new Error(`lerc: HTTP ${response.status} for ${url}`)
  const buffer = await response.arrayBuffer()
  // ArcGIS answers a missing tile with a short JSON error body and HTTP 200,
  // so an empty-ish response is checked here rather than trusted to the status.
  if (buffer.byteLength < 64) throw new TileNotFound(url)
  return lercRaster(decode(buffer))
}

export interface LercDemOptions extends FormatOptions {
  /** The tile address with {z}, {x} and {y} (ArcGIS orders them `/tile/{z}/{y}/{x}`). */
  url: string
  /** Where `lerc/lerc-wasm.wasm` is served. */
  wasmUrl?: string
}

/** A LERC tile service as a `raster-dem` source and a `dem` for the modes. */
export function lercDem(maplibregl: MapLibreProtocols, options: LercDemOptions): DemFormat {
  return createFormat(maplibregl, {
    kind: "lerc",
    read: (z, x, y, signal) => fetchLercTile(options.url.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)), { wasmUrl: options.wasmUrl, signal })
      .catch((error) => { if ((error as { status?: number })?.status === 404) return null; throw error }),
    // A hole is written 0 m with alpha 254.
    pixels: terrariumPixelsHolesAtZero,
  }, options)
}

export type { DemFormat, ElevationRaster, FormatOptions, FormatSource, MapLibreProtocols, MapWithSources } from "./format.ts"
