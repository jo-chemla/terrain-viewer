// The shared core behind every elevation mode: a tile fetched and decoded to
// metres once, kept in one cache whatever the number of modes reading it,
// and the tile with a border of pixels from its neighbours ("padded"), which
// is what a kernel needs at a tile's edge.
//
// Nothing here knows MapLibre, a tile scheme of an app or a host: what
// belongs to an application comes in as hooks at creation (createDemCore).
// The state (the cache, the decoded-tile loader, the worker pool) belongs to
// the instance; `defaultDemCore()` is one made with no hooks.
import { readBitmapPixels, RAW_BITMAP } from "./bitmap-pixels.ts"
import { computeWindowValues, type ElevationWindow } from "./kernels/window.ts"
import { EARTH_CIRCUMFERENCE_M, tileRowToLatRad, wrapTileX } from "./tile-math.ts"
import { createComputePool, defaultComputePool, type ComputePool } from "./compute-pool.ts"
import { markKeptGrid } from "./kept-grids.ts"

export type UpstreamEncoding = "terrarium" | "mapbox"

/** `valid` is only present when the tile had transparent pixels (titiler
 *  writes nodata as alpha 0) or pixels the `noData` hook marks: 1 where the
 *  sample is real, 0 where it is not. The elevation array itself is left as
 *  decoded, so the neighbourhood kernels keep their edge-replication
 *  behaviour; consumers that must not mix nodata into arithmetic check the
 *  mask. */
export type DecodedTile = { data: Float32Array; width: number; height: number; valid?: Uint8Array }

/** Where decoded tiles come from instead of the core's own fetch, decode and
 *  cache, when set: a server sets it so that every mode reads the one
 *  decoded-tile cache its other renderers read. Unset in the browser. The
 *  `paddedTile` hook is then not used either (tile by tile, so the modes
 *  share the reads the others made). */
export type DecodedTileLoader = (url: string, encoding: UpstreamEncoding, signal: AbortSignal) => Promise<DecodedTile | null>

/** A tile and its border read in one request, for a source that can answer
 *  any box (a WMS): `key` names the read in the cache, `read` returns
 *  `(n + 2 halo)²` heights (and a mask when it has holes). */
export interface PaddedTileRead {
  key: string
  read: (signal: AbortSignal) => Promise<DecodedTile | null>
}

/** What belongs to the application, given at creation. All optional. */
export interface DemCoreHooks {
  /** A tile address as a picture whose colours hold the height. The default
   *  fetches it. An app gives its own to read other schemes (an archive, a
   *  protocol of its own). */
  loadTile?: (url: string, signal: AbortSignal) => Promise<ImageBitmap | null>
  /** For a tile address, a test of the pixels that hold no data though they
   *  are opaque (a mark in the colour, as an archive may carry); undefined
   *  when the address has none. Transparent pixels are no data whatever it says. */
  noData?: (url: string) => ((r: number, g: number, b: number, a: number) => boolean) | undefined
  /** The source's own border: for a template that can answer a tile and
   *  `halo` pixels around it in one request, that request; null otherwise
   *  (the border then comes from the eight neighbours). */
  paddedTile?: (template: string, z: number, x: number, y: number, n: number, halo: number) => PaddedTileRead | null
  /** Decoded tiles kept (least recently used out first). Default 400. */
  cacheSize?: number
  /** Bytes of ancestor grids kept between tiles (least recently used out
   *  first). Default 32 MB, about fifteen grids of 512 px tiles; 0 keeps none. */
  ancestorCacheBytes?: number
  /** The worker pool of the heavy kernels. Default: the package's own. */
  pool?: ComputePool
}

/** One core: its cache, its loader, its pool. */
export interface DemCore {
  /** The decoded tiles, by address: `clear()` empties it. */
  readonly cache: Map<string, Promise<DecodedTile | null>>
  readonly hooks: DemCoreHooks
  readonly pool: ComputePool
  /** The ancestor grids kept between tiles (fetchAncestorGrid). */
  readonly ancestors: AncestorGridCache
  /** See DecodedTileLoader. */
  decodedTileLoader: DecodedTileLoader | null
  /** A tile as metres (fetchDecodedTile). */
  tile(url: string, encoding: UpstreamEncoding, signal: AbortSignal): Promise<DecodedTile | null>
  /** A tile and its border (fetchPaddedElevationGrid). */
  padded(template: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number, signal: AbortSignal, halo?: number, fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null>): Promise<PaddedElevationGrid>
}

const TILE_CACHE_MAX = 400
const ANCESTOR_CACHE_BYTES = 32 * 1024 * 1024

/** The ancestor grids of a core, kept between tiles: the tiles under one
 *  ancestor all read the same grid, which used to be put together again for
 *  each of them (about 1 ms a level for 512 px tiles).
 *
 *  It holds no elevation of its own beyond the grids: an entry is the grid
 *  made from decoded tiles of the core's tile cache (or of the decoded-tile
 *  loader), and it is only given back while those very tiles are still what
 *  the source answers. A source read again, a decoding that changed, a tile
 *  that failed and came back, a cache emptied: the tiles are other objects,
 *  and the grid is made again. So nothing has to be told to this cache. */
export interface AncestorGridCache {
  /** Bytes kept at most; set it to change the bound (0: keep none). */
  maxBytes: number
  /** Bytes kept now: the grids, their masks and their centre tiles. */
  readonly bytes: number
  /** Grids kept now. */
  readonly size: number
  /** Grids given back, and grids put together, since the core was made. */
  readonly hits: number
  readonly builds: number
  clear(): void
}

interface KeptGrid {
  grid: PaddedElevationGrid
  /** The decoded tiles the grid was made from, in order (null: none there).
   *  Held weakly, so that a kept grid does not keep nine tiles alive. */
  sources: (WeakRef<DecodedTile> | null)[]
  bytes: number
}

interface AncestorGrids extends AncestorGridCache {
  entries: Map<string, KeptGrid>
  bytes: number
  hits: number
  builds: number
}

function createAncestorGrids(maxBytes: number): AncestorGrids {
  const kept: AncestorGrids = {
    entries: new Map(), maxBytes, bytes: 0, hits: 0, builds: 0,
    get size() { return kept.entries.size },
    clear() { kept.entries.clear(); kept.bytes = 0 },
  }
  return kept
}

function gridBytes(grid: PaddedElevationGrid): number {
  const { centerTile } = grid
  return grid.padded.byteLength + (grid.paddedValid?.byteLength ?? 0) + centerTile.data.byteLength + (centerTile.valid?.byteLength ?? 0)
}

/** The kept grid of `key`, when it was made from exactly `sources`. */
function keptGridGet(kept: AncestorGrids, key: string, sources: (DecodedTile | null)[]): PaddedElevationGrid | undefined {
  const entry = kept.entries.get(key)
  if (!entry) return undefined
  const same = entry.sources.length === sources.length && entry.sources.every((ref, i) => (ref ? ref.deref() : null) === sources[i])
  kept.entries.delete(key)
  if (!same) { kept.bytes -= entry.bytes; return undefined }
  kept.entries.set(key, entry)
  kept.hits++
  return entry.grid
}

function keptGridSet(kept: AncestorGrids, key: string, sources: (DecodedTile | null)[], grid: PaddedElevationGrid): void {
  kept.builds++
  const bytes = gridBytes(grid)
  if (bytes > kept.maxBytes) return
  // From now on the grid is shared between tiles and never written again.
  markKeptGrid(grid.padded)
  kept.entries.set(key, { grid, sources: sources.map((tile) => (tile ? new WeakRef(tile) : null)), bytes })
  kept.bytes += bytes
  for (const [oldest, entry] of kept.entries) {
    if (kept.bytes <= kept.maxBytes) break
    kept.entries.delete(oldest)
    kept.bytes -= entry.bytes
  }
}

export function createDemCore(hooks: DemCoreHooks = {}): DemCore {
  const core: DemCore = {
    cache: new Map<string, Promise<DecodedTile | null>>(),
    hooks,
    pool: hooks.pool ?? defaultComputePool(),
    ancestors: createAncestorGrids(hooks.ancestorCacheBytes ?? ANCESTOR_CACHE_BYTES),
    decodedTileLoader: null,
    tile: (url, encoding, signal) => fetchDecodedTile(core, url, encoding, signal),
    padded: (template, encoding, z, x, y, n, signal, halo, fetchTile) => fetchPaddedElevationGrid(core, template, encoding, z, x, y, n, signal, halo, fetchTile),
  }
  return core
}

let defaultCore: DemCore | undefined
/** The core made with no hooks, for a caller that does not need its own. */
export function defaultDemCore(): DemCore {
  return (defaultCore ??= createDemCore())
}

export { createComputePool }

// -------------------------
// Decoded-tile LRU cache — shared by every mode, since with more than one
// active at once they're all decoding the exact same upstream tiles (same
// terrain source, same z/x/y neighborhoods). One cache means the expensive
// part (fetch + RGBA-to-elevation decode) happens once per tile regardless of
// how many derived layers are turned on — only the cheap per-pixel kernel
// math (Horn gradient, Laplacian, etc.) repeats per mode.
// -------------------------

function cacheGet(cache: Map<string, Promise<DecodedTile | null>>, key: string) {
  const value = cache.get(key)
  if (value) {
    cache.delete(key)
    cache.set(key, value)
  }
  return value
}

function cacheSet(core: DemCore, key: string, value: Promise<DecodedTile | null>) {
  const cache = core.cache
  if (cache.size >= (core.hooks.cacheSize ?? TILE_CACHE_MAX)) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) cache.delete(oldestKey)
  }
  cache.set(key, value)
}

/** The default `loadTile`: the address fetched, its picture decoded with no
 *  colour conversion and no premultiplied alpha. */
export async function fetchTileBitmap(url: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  const response = await fetch(url, { signal })
  if (!response.ok) return null
  const blob = await response.blob()
  return createImageBitmap(blob, RAW_BITMAP)
}

export async function fetchDecodedTile(
  core: DemCore,
  url: string,
  encoding: UpstreamEncoding,
  signal: AbortSignal,
): Promise<DecodedTile | null> {
  if (core.decodedTileLoader) return core.decodedTileLoader(url, encoding, signal)
  const cache = core.cache
  const cached = cacheGet(cache, url)
  if (cached) {
    joinSharedFetch(cached, signal)
    return cached
  }

  // The fetch is shared by every tile that needs this one (as its own tile or
  // as a neighbour of its halo), so it runs on its own controller, cancelled
  // only once every waiting tile has been cancelled. It used to run on the
  // first requester's signal: panning cancelled that tile, the shared fetch
  // resolved null, and the still-visible tiles awaiting it built their halo
  // from their own edge pixels, a seam as wide as the halo (8 to 32 px in
  // Openness) that the result cache then kept (2026-11-17).
  const controller = new AbortController()
  const fetchSignal = controller.signal
  const loadTile = core.hooks.loadTile ?? fetchTileBitmap
  const decode = async (): Promise<DecodedTile | null> => {
    const bitmap = await loadTile(url, fetchSignal)
    if (!bitmap) return null
    // Through a VideoFrame where there is one: see bitmap-pixels.ts.
    const { data, width, height } = await readBitmapPixels(bitmap)

    const elevations = new Float32Array(width * height)
    let valid: Uint8Array | undefined
    const terrarium = encoding === "terrarium"
    const noData = core.hooks.noData?.(url)
    for (let i = 0, j = 0; i < width * height; i++, j += 4) {
      const r = data[j], g = data[j + 1], b = data[j + 2]
      elevations[i] = terrarium
        ? (r * 256 + g + b / 256) - 32768
        : -10000 + (r * 256 * 256 + g * 256 + b) * 0.1
      if (data[j + 3] < 255 || (noData !== undefined && noData(r, g, b, data[j + 3]))) {
        if (!valid) valid = new Uint8Array(width * height).fill(1)
        valid[i] = 0
      }
    }
    return valid ? { data: elevations, width, height, valid } : { data: elevations, width, height }
  }

  const promise = (async (): Promise<DecodedTile | null> => {
    try {
      return await decode()
    } catch {
      // A tile fetch/decode failure is often transient — a rate-limited WMS
      // endpoint (some, like IGN's, cap at 1 req/sec while the Horn kernel fires 9
      // concurrent neighbor requests per output tile) or a momentary COG
      // byte-range read blip. One short-delayed retry clears most of these
      // without letting a single bad tile block the whole neighborhood — the
      // caller still falls back gracefully to neighboring/center data if this
      // second attempt also fails.
      if (fetchSignal.aborted) return null
      await new Promise((resolve) => setTimeout(resolve, 400))
      if (fetchSignal.aborted) return null
      try {
        return await decode()
      } catch {
        return null
      }
    }
  })()

  sharedFetches.set(promise, { controller, waiters: 0 })
  joinSharedFetch(promise, signal)
  cacheSet(core, url, promise)
  promise.then((result) => { if (!result) cache.delete(url) })
  return promise
}

/** Waiting tiles per shared decoded-tile fetch (see fetchDecodedTile). Keyed
 *  by the promise a core's cache holds, so it is the core's own though it
 *  is declared once. */
const sharedFetches = new WeakMap<Promise<DecodedTile | null>, { controller: AbortController; waiters: number }>()

function joinSharedFetch(promise: Promise<DecodedTile | null>, signal: AbortSignal): void {
  const shared = sharedFetches.get(promise)
  if (!shared) return
  if (signal.aborted) {
    if (shared.waiters === 0) shared.controller.abort()
    return
  }
  shared.waiters++
  signal.addEventListener("abort", () => {
    shared.waiters--
    if (shared.waiters <= 0) shared.controller.abort()
  }, { once: true })
}

export interface PaddedElevationGrid {
  /** (n+2*halo)x(n+2*halo) elevation grid: the tile's own n x n pixels plus a
   *  halo-pixel border sampled from its 8 same-zoom neighbors (edge/world-boundary
   *  pixels repeat the nearest neighbor's edge). No extra tile fetches are
   *  needed for halo > 1 up to a tile since each same-zoom neighbor is already
   *  fetched in full — a wider halo just reads further into data that's
   *  already resolved. */
  padded: Float32Array
  stride: number
  centerTile: DecodedTile
  /** Same layout as `padded`: 1 where the sample is real data, 0 on a
   *  nodata pixel (a VRT or COG hole, a difference's missing operand).
   *  Only present when one of the nine tiles had a hole; absent means all
   *  valid. Holes decode as elevation 0, so any kernel that spans one sees
   *  a cliff to sea level - detectors check this mask before trusting a
   *  value. */
  paddedValid?: Uint8Array
}

/** The tile and its halo in one read of the source's own (the `paddedTile`
 *  hook: a WMS GetMap grown by the halo). The floats come as the source
 *  gives them, no Terrarium round trip; the hole mask becomes the grid's
 *  validity. Cached in the same decoded-tile cache under the read's key, so
 *  the modes sharing a tile share the read. */
async function fetchOwnBorderGrid(core: DemCore, own: PaddedTileRead, n: number, halo: number, signal: AbortSignal): Promise<PaddedElevationGrid | null> {
  const cache = core.cache
  const stride = n + 2 * halo
  const url = own.key
  const cached = cacheGet(cache, url)
  // A read runs on its first requester's signal. When that one is cancelled
  // (a pan, a source whose tiles were reloaded) the read fails, and its
  // rejection used to stay in the cache: every later request for the tile
  // failed at once, for good ("signal is aborted", 0 ms; IGN LiDAR HD under
  // the River REM drew no tile at all, 2026-11-26). A failed read leaves the
  // cache, and a requester that was not itself cancelled reads again.
  const keep = (promise: Promise<DecodedTile | null>) => {
    cacheSet(core, url, promise)
    promise.catch(() => { if (cache.get(url) === promise) cache.delete(url) })
    return promise
  }
  let tile: DecodedTile | null
  try {
    tile = await (cached ?? keep(own.read(signal)))
  } catch (error) {
    if (!cached || signal.aborted) throw error
    tile = await keep(own.read(signal))
  }
  if (!tile) return null
  // The centre tile, cut out of the grid, for callers that read it.
  const center = new Float32Array(n * n)
  const centerValid = tile.valid ? new Uint8Array(n * n) : undefined
  for (let row = 0; row < n; row++) {
    center.set(tile.data.subarray((row + halo) * stride + halo, (row + halo) * stride + halo + n), row * n)
    if (centerValid) centerValid.set(tile.valid!.subarray((row + halo) * stride + halo, (row + halo) * stride + halo + n), row * n)
  }
  const centerTile: DecodedTile = centerValid ? { data: center, width: n, height: n, valid: centerValid } : { data: center, width: n, height: n }
  return tile.valid ? { padded: tile.data, stride, centerTile, paddedValid: tile.valid } : { padded: tile.data, stride, centerTile }
}

const fittedTiles = new WeakMap<DecodedTile, DecodedTile>()
/** A decoded tile whose side is a whole multiple of the size the caller
 *  works at, averaged down to that size (holes left out of the averages);
 *  any other tile as it is. Kept per tile: nine grids share each one. */
function fitTileToSize(t: DecodedTile, n: number): DecodedTile {
  if (t.width === n || t.width !== t.height || t.width < n || t.width % n !== 0) return t
  const hit = fittedTiles.get(t)
  if (hit && hit.width === n) return hit
  const k = t.width / n
  const data = new Float32Array(n * n)
  const valid = t.valid ? new Uint8Array(n * n) : undefined
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let sum = 0, cnt = 0
      for (let dj = 0; dj < k; dj++) {
        const row = (j * k + dj) * t.width + i * k
        for (let di = 0; di < k; di++) {
          if (t.valid && !t.valid[row + di]) continue
          sum += t.data[row + di]; cnt++
        }
      }
      data[j * n + i] = cnt ? sum / cnt : t.data[j * k * t.width + i * k]
      if (valid) valid[j * n + i] = cnt ? 1 : 0
    }
  }
  const out = { ...t, data, width: n, height: n, valid } as DecodedTile
  fittedTiles.set(t, out)
  return out
}

/** The pixels beyond a tile's edge, once for every mode: the tile's own
 *  n x n pixels and a border of `halo` pixels (default 1, a 3x3 window;
 *  2 for the structure tensor's 5x5; a search radius for sky view, openness
 *  and shadows). The border comes, in this order, from:
 *   1. the source's own border, when the `paddedTile` hook says the source
 *      can answer the tile and its halo in one request (a WMS);
 *   2. the same-zoom neighbours, each fetched once through the cache: eight
 *      for a halo up to a tile, 24 up to two tiles;
 *   3. where a neighbour is missing (the world's edge, a failed fetch, the
 *      end of a small archive), the centre tile's own edge pixels, repeated.
 *  What lies further than the halo comes from ancestor tiles, one level per
 *  octave: fetchAncestorGrid. */
export function fetchPaddedElevationGrid(
  core: DemCore,
  upstreamTemplate: string,
  encoding: UpstreamEncoding,
  z: number,
  x: number,
  y: number,
  n: number,
  abortSignal: AbortSignal,
  halo = 1,
  /** Overrides how each of the same-zoom tiles (center + neighbors) is
   *  fetched+decoded — defaults to the normal cached fetchDecodedTile call.
   *  Used by the local relief model's ancestor fetch to request a WMS
   *  ancestor at a reduced pixel size and bilinear-upsample the result back
   *  to n×n itself, instead of trusting the upstream WMS server's own
   *  (often nearest-neighbor) downsampling for a large zoom-level jump.
   *  Every other caller/upstream type leaves this at its default. */
  fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null>,
): Promise<PaddedElevationGrid> {
  return paddedGrid(core, upstreamTemplate, encoding, z, x, y, n, abortSignal, halo, fetchTile, false)
}

/** fetchPaddedElevationGrid, and with `keep` the grid kept in the core for
 *  the next tile that asks the same one (the ancestor grids). */
async function paddedGrid(
  core: DemCore, upstreamTemplate: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number,
  abortSignal: AbortSignal, halo: number,
  fetchTile: ((url: string, signal: AbortSignal) => Promise<DecodedTile | null>) | undefined,
  keep: boolean,
): Promise<PaddedElevationGrid> {
  const worldSize = 1 << z

  // A source that answers any box at any size gives the tile and its halo in
  // ONE request, instead of the tile plus its eight neighbours (nine
  // requests, eight of them for a one pixel border). On IGN LiDAR HD a 2 x 2
  // view of slope went from 16 GetMaps to 4. Only for the plain fetch (the
  // local relief model's ancestor rewrite passes its own); the hook says
  // where it applies.
  if (!fetchTile && !core.decodedTileLoader && core.hooks.paddedTile) {
    const own = core.hooks.paddedTile(upstreamTemplate, z, x, y, n, halo)
    if (own) {
      const grid = await fetchOwnBorderGrid(core, own, n, halo, abortSignal)
      // Its heights are the cached read's own array: the same one for every
      // tile that asks, and never written.
      if (grid && keep) markKeptGrid(grid.padded)
      if (grid) return grid
    }
  }
  const fetchOne = fetchTile ?? ((url: string, signal: AbortSignal) => fetchDecodedTile(core, url, encoding, signal))

  const upstreamUrl = (tx: number, ty: number) =>
    upstreamTemplate.replace("{z}", String(z)).replace("{x}", String(tx)).replace("{y}", String(ty))

  // Rings of same-zoom neighbours: one for a halo up to a tile, two up to two
  // tiles (Hard Shadows' long radii: 25 tiles, the view's border one ring
  // wider, every tile cached and shared by its neighbours).
  const rings = Math.max(1, Math.ceil(halo / n))
  const tilePromises = new Map<string, Promise<DecodedTile | null>>()
  for (let tdy = -rings; tdy <= rings; tdy++) {
    const ty = y + tdy
    if (ty < 0 || ty >= worldSize) continue
    for (let tdx = -rings; tdx <= rings; tdx++) {
      const tx = wrapTileX(x + tdx, z)
      tilePromises.set(`${tdx},${tdy}`, fetchOne(upstreamUrl(tx, ty), abortSignal))
    }
  }

  const resolved = new Map<string, DecodedTile | null>()
  await Promise.all(
    Array.from(tilePromises.entries()).map(async ([key, promise]) => {
      resolved.set(key, await promise)
    }),
  )

  // A cancelled request may have cancelled the shared neighbour fetches it was
  // the last to wait on: its halo could hold edge-clamped stand-ins, so it must
  // never produce a result (a result cache would keep the seam).
  if (abortSignal.aborted) throw new DOMException("Aborted", "AbortError")
  // A source declared 256 that serves 512 px tiles (Open Waters Seascape, the
  // Spanish IDEE Terrain-RGB, Re:Earth): the grid below copies n columns, so
  // it took the top-left quarter of each tile and every computed mode (and
  // the Iso-line) was drawn at twice its size from the tile's corner.
  for (const [key, t] of resolved) if (t) resolved.set(key, fitTileToSize(t, n))
  const centerTile = resolved.get("0,0")
  if (!centerTile) throw new Error(`Failed to fetch center tile at ${z}/${x}/${y}`)

  // The nine (or 25) sources, a missing neighbour (world edge, failed fetch,
  // the end of a small archive) standing in as the centre tile, whose edge
  // pixels go on into the halo; indexed [tdy + rings][tdx + rings].
  // Resolved once, not per pixel: the per-pixel Map lookup on a
  // template-string key cost ~44 ms of a 512 px tile (2026-11-16), for every
  // derived mode.
  const offsets = Array.from({ length: 2 * rings + 1 }, (_, i) => i - rings)
  const sources: (DecodedTile | null)[][] = offsets.map((tdy) => offsets.map((tdx) => resolved.get(`${tdx},${tdy}`) ?? null))

  // A kept grid, when these very tiles made it (see AncestorGridCache).
  // (A bound set to nothing empties it.)
  if (keep && core.ancestors.maxBytes <= 0 && core.ancestors.size) core.ancestors.clear()
  const kept = keep && core.ancestors.maxBytes > 0 ? (core.ancestors as AncestorGrids) : null
  const keptKey = kept ? `${upstreamTemplate}\n${encoding}\n${z}/${x}/${y}\n${n}\n${halo}` : ""
  const keptSources = kept ? sources.flat() : []
  if (kept) {
    const grid = keptGridGet(kept, keptKey, keptSources)
    if (grid) return grid
  }
  const anyHoles = Array.from(resolved.values()).some((t) => t?.valid)

  const stride = n + 2 * halo
  const padded = new Float32Array(stride * stride)
  const paddedValid = anyHoles ? new Uint8Array(stride * stride) : undefined
  // Column spans of the padded row, one per tile column: the left halo, the
  // tile's own n columns, the right halo.
  const spans = offsets
    .map((tdx) => [tdx, Math.max(0, halo + tdx * n), Math.min(stride, halo + (tdx + 1) * n)] as const)
    .filter(([, pc0, pc1]) => pc1 > pc0)
  for (let pr = 0; pr < stride; pr++) {
    const globalRow = pr - halo
    const tdy = Math.min(rings, Math.max(-rings, Math.floor(globalRow / n)))
    const srcRow = globalRow - tdy * n
    const rowBase = pr * stride
    for (const [tdx, pc0, pc1] of spans) {
      const own = sources[tdy + rings][tdx + rings]
      const source = own ?? centerTile
      const r = Math.min(Math.max(own ? srcRow : globalRow, 0), source.height - 1)
      const srcBase = r * source.width
      const maxC = source.width - 1
      const colShift = own ? halo + tdx * n : halo
      // Same clamps as before, row and column, but a straight copy where the
      // whole span lies inside the source row (the tile's own n columns).
      const c0 = pc0 - colShift, c1 = pc1 - colShift
      if (c0 >= 0 && c1 - 1 <= maxC) {
        padded.set(source.data.subarray(srcBase + c0, srcBase + c1), rowBase + pc0)
      } else {
        for (let pc = pc0; pc < pc1; pc++) {
          const c = pc - colShift
          padded[rowBase + pc] = source.data[srcBase + (c < 0 ? 0 : c > maxC ? maxC : c)]
        }
      }
      if (paddedValid) {
        const valid = source.valid
        for (let pc = pc0; pc < pc1; pc++) {
          if (!valid) { paddedValid[rowBase + pc] = 1; continue }
          const c = pc - colShift
          paddedValid[rowBase + pc] = valid[srcBase + (c < 0 ? 0 : c > maxC ? maxC : c)]
        }
      }
    }
  }

  const grid: PaddedElevationGrid = paddedValid ? { padded, stride, centerTile, paddedValid } : { padded, stride, centerTile }
  if (kept) keptGridSet(kept, keptKey, keptSources, grid)
  return grid
}

/** An ancestor tile as a coarse level of the tile z/x/y. */
export interface AncestorGrid {
  /** The ancestor tile padded by one pixel from its own neighbours. */
  grid: PaddedElevationGrid
  /** Zoom levels climbed (the levels asked for, or fewer near the world's root). */
  levels: number
  /** Fine pixels per ancestor pixel, a side: 2^levels. */
  scale: number
  /** Where the tile sits inside the ancestor's footprint, in tiles of its own zoom. */
  xOffsetTiles: number
  yOffsetTiles: number
}

/** What lies further than a tile's own neighbours: the ancestor `levels`
 *  zooms up (capped at the world's root), padded by one pixel. A pixel of it
 *  covers 2^levels pixels of the tile, so a ring at a radius of 2^levels
 *  pixels is one step on it. Fetched once through the cache and shared by
 *  every tile under the ancestor: the grid itself is kept (core.ancestors),
 *  so two tiles under one ancestor are given the same object, which must
 *  not be written. The local relief model, local dominance and the fast sky
 *  view read it. */
export function fetchAncestorGrid(
  core: DemCore, upstreamTemplate: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number,
  wantedLevels: number, signal: AbortSignal,
  fetchTile?: (url: string, signal: AbortSignal) => Promise<DecodedTile | null>,
): Promise<AncestorGrid> {
  const levels = Math.min(wantedLevels, z)
  const scale = 1 << levels
  const ancestorZ = z - levels
  const ancestorX = x >> levels
  const ancestorY = y >> levels
  return paddedGrid(core, upstreamTemplate, encoding, ancestorZ, ancestorX, ancestorY, n, signal, 1, fetchTile, true)
    .then((grid) => ({
      grid,
      levels,
      scale,
      // This fine tile's position within the ancestor's footprint, in
      // ancestor-tile units — maps a fine pixel into the ancestor's own pixel
      // space (with the half-pixel box-center recentering of the kernels).
      xOffsetTiles: x - (ancestorX << levels),
      yOffsetTiles: y - (ancestorY << levels),
    }))
}

/** Whether every pixel bilinearSamplePadded would blend at (px, py) is real
 *  data. Always true for a grid without holes. */
export function bilinearValidPadded(grid: PaddedElevationGrid, px: number, py: number): boolean {
  const { paddedValid, stride } = grid
  if (!paddedValid) return true
  const gx = px + 1
  const gy = py + 1
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const clamp = (v: number) => Math.min(Math.max(v, 0), stride - 1)
  const x0c = clamp(x0), x1c = clamp(x0 + 1), y0c = clamp(y0), y1c = clamp(y0 + 1)
  return !!(paddedValid[y0c * stride + x0c] && paddedValid[y0c * stride + x1c] && paddedValid[y1c * stride + x0c] && paddedValid[y1c * stride + x1c])
}

/** Bilinearly samples a PaddedElevationGrid at a fractional (px, py) given in the
 *  tile's own *unpadded* pixel space (0..n, y-down) — used to read a coarse
 *  ancestor grid at a fine-tile pixel's mapped coordinate without boxy edges. */
export function bilinearSamplePadded(grid: PaddedElevationGrid, px: number, py: number): number {
  const { padded, stride } = grid
  const gx = px + 1
  const gy = py + 1
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const fx = gx - x0
  const fy = gy - y0
  const clamp = (v: number) => Math.min(Math.max(v, 0), stride - 1)
  const x0c = clamp(x0), x1c = clamp(x0 + 1), y0c = clamp(y0), y1c = clamp(y0 + 1)
  const v00 = padded[y0c * stride + x0c]
  const v10 = padded[y0c * stride + x1c]
  const v01 = padded[y1c * stride + x0c]
  const v11 = padded[y1c * stride + x1c]
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy
}

/** One tile of a measure of the 3 x 3 window (aspect, a curvature, TPI, TRI,
 *  roughness): the tile and its eight neighbours fetched, `computeValue`
 *  called once per pixel. The values are neither clamped nor rounded. */
export async function computeWindowTile(
  core: DemCore, upstreamTemplate: string, encoding: UpstreamEncoding, z: number, x: number, y: number, n: number,
  signal: AbortSignal, computeValue: (window: ElevationWindow) => number,
): Promise<Float64Array> {
  const worldSize = 1 << z
  const { padded, stride } = await fetchPaddedElevationGrid(core, upstreamTemplate, encoding, z, x, y, n, signal)

  const groundResolutionM = EARTH_CIRCUMFERENCE_M / (n * worldSize)
  const latCenterRad = tileRowToLatRad(y + 0.5, z)
  const scale = Math.cos(latCenterRad)
  const scaledGroundResolutionM = groundResolutionM * scale

  const values = new Float64Array(n * n)
  computeWindowValues(padded, stride, n, n, scaledGroundResolutionM, computeValue, values)
  return values
}
