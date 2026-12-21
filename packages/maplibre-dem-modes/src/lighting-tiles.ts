// One tile of each lighting mode, from a DEM address: cast shadows, the
// normal map, Phong shading and a matcap. RGBA pixels, drawn as they are by a
// `raster` layer. These are the CPU paths; an app with a WebGL path of its
// own passes it in and keeps these as the fallback.
import {
  fetchPaddedElevationGrid, groundResolutionM, tileRowToLatRad, RAD_TO_DEG, YIELD_EVERY_ROWS, yieldToMainThread,
  computeNormalRows, computeShadowTile, gpuShadowPixels,
  type ComputePath, type DemCore, type PaddedElevationGrid, type ShadowKernelInput,
} from "@iconem/dem-core"
import type { DemAddress } from "./address.ts"

// ---------- cast shadows ----------

export interface ShadowTileOptions {
  /** Where the sun is, degrees clockwise from north. */
  azimuthDeg: number
  /** Height of the sun above the horizon, degrees. */
  altitudeDeg: number
  /** How far toward the sun an obstacle is looked for, in tile pixels (two
   *  tiles at most: the fetch stops at two rings of neighbours). */
  radiusPx: number
  /** Whether the request has been superseded: checked before the kernel runs
   *  and after a worker answers. Default: the signal alone. */
  stale?: () => boolean
  /** Where the tile is computed (default "cpu"). A GPU path marches each
   *  pixel toward the sun instead of the sweep: shadow edges can differ by
   *  about a pixel. */
  compute?: ComputePath
}

/** Plain dark, opaque in shadow and transparent where lit: the layer's
 *  opacity sets how dark it reads.
 *
 *  A cast shadow only ever cares about ONE direction, straight toward the
 *  sun's azimuth: a pixel is in shadow when something within the radius
 *  toward the sun rises above the sun's own angle in the sky. The kernel
 *  answers that with a shadow-height sweep (cost independent of the radius);
 *  a halo above one tile comes from a second ring of same-zoom neighbours. */
/** What the shadow kernel is given for one tile: the grid with a halo of
 *  the radius, the step toward the sun and its height. */
export async function shadowInput(dem: DemAddress, z: number, x: number, y: number, options: ShadowTileOptions, signal: AbortSignal): Promise<ShadowKernelInput> {
  const { core, tiles, encoding, tileSize: n } = dem
  const { azimuthDeg, altitudeDeg, radiusPx } = options

  const { padded, stride } = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, signal, radiusPx)

  const latDeg = tileRowToLatRad(y + 0.5, z) * (180 / Math.PI)
  const groundResM = groundResolutionM(latDeg, z, n)

  // Direction TOWARD the sun in (row=south-component, col=east-component)
  // pixel-step space — azimuth 0 (north) steps toward negative row
  // (northward, i.e. up-tile).
  const azimuthRad = (azimuthDeg * Math.PI) / 180
  const altitudeRad = (altitudeDeg * Math.PI) / 180
  const dCol = Math.sin(azimuthRad)
  const dRow = -Math.cos(azimuthRad)

  return { padded, stride, n, radiusPx, dRow, dCol, groundResM, altitudeRad }
}

export async function shadowTile(dem: DemAddress, z: number, x: number, y: number, options: ShadowTileOptions, signal: AbortSignal): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { core, tileSize: n } = dem
  const stale = options.stale ?? (() => signal.aborted)
  const input = await shadowInput(dem, z, x, y, options, signal)

  // The whole tile in the worker pool, where there is one: the sweep takes a
  // few ms a tile, in one piece (it is not row-separable, so no yielding
  // inside a tile).
  if (stale()) throw new DOMException("Aborted", "AbortError")
  if (options.compute && options.compute !== "cpu") {
    const pixels = await gpuShadowPixels(options.compute, input)
    if (stale()) throw new DOMException("Aborted", "AbortError")
    if (pixels) return pixels
  }
  if (core.pool.inWorker()) {
    const pixels = await core.pool.compute("shadow", input)
    if (stale()) throw new DOMException("Aborted", "AbortError")
    return pixels
  }

  const outData = new Uint8ClampedArray(n * n * 4)
  computeShadowTile(input, outData)
  return outData
}

// ---------- the normal map ----------

/** A WebGL (or other) path for the normal map: the pixels, or null to fall
 *  back on the CPU loop. */
export type NormalPixelsGpu = (padded: Float32Array, stride: number, n: number, invScale: number) => Uint8ClampedArray | null

export interface NormalPixels { pixels: Uint8ClampedArray; grid: PaddedElevationGrid }

async function computeNormalPixelsUncached(dem: DemAddress, z: number, x: number, y: number, signal: AbortSignal, gpu?: NormalPixelsGpu): Promise<NormalPixels> {
  const { core, tiles, encoding, tileSize: n } = dem
  const grid = await fetchPaddedElevationGrid(core, tiles, encoding, z, x, y, n, signal)
  const { padded, stride } = grid

  const latCenterDeg = tileRowToLatRad(y + 0.5, z) * RAD_TO_DEG
  const groundResM = groundResolutionM(latCenterDeg, z, n)
  const invScale = 1 / groundResM

  const gpuPixels = gpu?.(padded, stride, n, invScale)
  if (gpuPixels) return { pixels: gpuPixels, grid }

  // A band of rows at a time, so the page keeps answering.
  const pixels = new Uint8ClampedArray(n * n * 4)
  const band = new Float64Array(YIELD_EVERY_ROWS * n * 3)
  for (let row0 = 0; row0 < n; row0 += YIELD_EVERY_ROWS) {
    if (row0 > 0) {
      if (signal.aborted) throw new Error("Aborted")
      await yieldToMainThread()
    }
    const row1 = Math.min(n, row0 + YIELD_EVERY_ROWS)
    computeNormalRows(padded, stride, n, row0, row1, invScale, band)
    for (let i = 0, count = (row1 - row0) * n, idx = row0 * n * 4; i < count; i++, idx += 4) {
      pixels[idx] = Math.round((band[i * 3] * 0.5 + 0.5) * 255)
      pixels[idx + 1] = Math.round((band[i * 3 + 1] * 0.5 + 0.5) * 255)
      pixels[idx + 2] = Math.round((band[i * 3 + 2] * 0.5 + 0.5) * 255)
      pixels[idx + 3] = 255
    }
  }

  return { pixels, grid }
}

const NORMAL_PIXELS_CACHE_MAX = 200
interface NormalPixelsCacheEntry {
  promise: Promise<NormalPixels>
  /** This entry's OWN AbortController — never the same object as any single
   *  caller's signal, so one caller's cancellation can't poison the entry
   *  for others sharing it. */
  controller: AbortController
  /** How many callers currently await this entry — the shared computation
   *  is only aborted once this reaches zero. */
  refCount: number
}
/** The normal maps kept, per core (Phong and matcap redraw from them when
 *  only the light or the rotation changes). */
const normalPixelsCaches = new WeakMap<DemCore, Map<string, NormalPixelsCacheEntry>>()

/** The normal map of a tile: R, G, B = (nx, ny, nz) × 0.5 + 0.5, the
 *  gradient being Horn's sum (8 times the slope), x counted toward the west
 *  and y toward the south. Also what Phong and matcap shade from, so it is
 *  kept: a new light or rotation on the same tile recomputes nothing here.
 *
 *  `signal` is the CALLER's own; the shared computation runs on a controller
 *  of its own, aborted only when EVERY caller interested in it has gone
 *  away. Dragging a light fires a request per commit, each for the SAME tile;
 *  MapLibre cancels the superseded one, and if that signal drove the shared
 *  entry its abort would reject the promise for every other caller too (a
 *  visible flicker: some commits' tiles silently kept the previous light). */
export function normalPixels(dem: DemAddress, z: number, x: number, y: number, signal: AbortSignal, gpu?: NormalPixelsGpu): Promise<NormalPixels> {
  let cache = normalPixelsCaches.get(dem.core)
  if (!cache) { cache = new Map(); normalPixelsCaches.set(dem.core, cache) }
  const normalPixelsCache = cache
  const key = `${dem.tiles}|${dem.encoding}|${z}|${x}|${y}|${dem.tileSize}`
  let entry = normalPixelsCache.get(key)
  if (!entry) {
    const internalController = new AbortController()
    const promise = computeNormalPixelsUncached(dem, z, x, y, internalController.signal, gpu)
    entry = { promise, controller: internalController, refCount: 0 }
    // A rejected promise (internal abort, network failure) shouldn't poison
    // the cache for a subsequent, potentially-successful retry of the same tile.
    promise.catch(() => normalPixelsCache.delete(key))
    if (normalPixelsCache.size >= NORMAL_PIXELS_CACHE_MAX) {
      const oldestKey = normalPixelsCache.keys().next().value
      if (oldestKey !== undefined) normalPixelsCache.delete(oldestKey)
    }
    normalPixelsCache.set(key, entry)
  } else {
    // Bump to most-recently-used (Map preserves insertion order, so
    // delete+re-set moves this key to the end).
    normalPixelsCache.delete(key)
    normalPixelsCache.set(key, entry)
  }

  entry.refCount++
  const onCallerAbort = () => {
    entry!.refCount--
    // Only abort the shared computation once NO caller is still waiting on it.
    if (entry!.refCount <= 0) entry!.controller.abort()
  }
  if (signal.aborted) onCallerAbort()
  else signal.addEventListener("abort", onCallerAbort, { once: true })

  return entry.promise
}

// ---------- Phong ----------

/** A Fresnel rim: strength, falloff exponent, dark or white. */
export interface PhongFresnel { strength: number; power: number; dark: boolean }

const AMBIENT = 0.35
const SHININESS = 32

/** A compass azimuth (clockwise from north) and a height above the horizon
 *  as a unit vector in the normal map's own (nx, ny, nz) space. The signs are
 *  pinned by measurement against MapLibre's own hillshade (correlation of
 *  the two renders' luminance), not derived. */
export function lightVector(azimuthDeg: number, altitudeDeg: number): [number, number, number] {
  const azRad = (azimuthDeg * Math.PI) / 180
  const elRad = (altitudeDeg * Math.PI) / 180
  const cosEl = Math.cos(elRad)
  return [-Math.sin(azRad) * cosEl, -Math.cos(azRad) * cosEl, Math.sin(elRad)]
}

/** Phong shading of a normal map, as an overlay for "over" blending: black
 *  with alpha (1 - intensity) where the light darkens, white with alpha
 *  (total - 1) where a highlight brightens; transparent at full, plain light.
 *  A raster layer has no multiply nor screen blend, so the two regimes share
 *  the alpha channel, split at the neutral point. */
export function shadePhong(
  normalPixels: Uint8ClampedArray, n: number,
  diffuseStrength: number, specularStrength: number, lightDir: [number, number, number], exaggeration: number,
  fresnel: PhongFresnel = { strength: 0, power: 3, dark: false },
): Uint8ClampedArray {
  const [lx, ly, lz] = lightDir
  const vx = 0, vy = 0, vz = 1
  let hx = lx + vx, hy = ly + vy, hz = lz + vz
  const hLen = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1
  hx /= hLen; hy /= hLen; hz /= hLen

  const out = new Uint8ClampedArray(n * n * 4)
  for (let i = 0; i < n * n; i++) {
    const idx = i * 4
    let nx = (normalPixels[idx] / 255) * 2 - 1
    let ny = (normalPixels[idx + 1] / 255) * 2 - 1
    let nz = (normalPixels[idx + 2] / 255) * 2 - 1

    if (exaggeration !== 1) {
      const sx = (nx / nz) * exaggeration
      const sy = (ny / nz) * exaggeration
      const len = Math.sqrt(sx * sx + sy * sy + 1) || 1
      nx = sx / len
      ny = sy / len
      nz = 1 / len
    }

    const diffuse = diffuseStrength * Math.max(nx * lx + ny * ly + nz * lz, 0)
    let diffuseIntensity = Math.min(Math.max(AMBIENT + diffuse, 0), 1)

    const specDot = Math.max(nx * hx + ny * hy + nz * hz, 0)
    const specular = specularStrength * Math.pow(specDot, SHININESS)
    const rim = fresnel.strength > 0 ? fresnel.strength * Math.pow(1 - Math.min(Math.max(nz, 0), 1), fresnel.power) : 0
    if (fresnel.dark) diffuseIntensity *= 1 - Math.min(rim, 1)
    const total = diffuseIntensity + specular + (fresnel.dark ? 0 : rim)

    if (total <= 1) {
      const alpha = Math.round((1 - total) * 255)
      out[idx] = 0
      out[idx + 1] = 0
      out[idx + 2] = 0
      out[idx + 3] = alpha
    } else {
      const alpha = Math.round(Math.min(total - 1, 1) * 255)
      out[idx] = 255
      out[idx + 1] = 255
      out[idx + 2] = 255
      out[idx + 3] = alpha
    }
  }
  return out
}

// ---------- matcap ----------

export interface MatcapPixels { data: Uint8ClampedArray; width: number; height: number }

const matcapPixelCache = new Map<string, Promise<MatcapPixels>>()

/** A matcap picture's pixels, fetched and decoded once per address. */
export function loadMatcapPixels(url: string): Promise<MatcapPixels> {
  const cached = matcapPixelCache.get(url)
  if (cached) return cached
  const promise = (async () => {
    const res = await fetch(url)
    const blob = await res.blob()
    const bitmap = await createImageBitmap(blob)
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    return { data: imageData.data, width: canvas.width, height: canvas.height }
  })()
  matcapPixelCache.set(url, promise)
  return promise
}

/** A matcap: each pixel takes the colour the picture has where a lit sphere
 *  has the same normal. `rotationRad` turns the picture about the vertical. */
export async function shadeMatcap(
  normalPixels: Uint8ClampedArray, n: number, matcapUrl: string, rotationRad: number, exaggeration: number,
): Promise<Uint8ClampedArray> {
  const matcap = await loadMatcapPixels(matcapUrl)
  const cosR = Math.cos(rotationRad)
  const sinR = Math.sin(rotationRad)
  const out = new Uint8ClampedArray(n * n * 4)
  for (let i = 0; i < n * n; i++) {
    const idx = i * 4
    let nx = (normalPixels[idx] / 255) * 2 - 1
    let ny = (normalPixels[idx + 1] / 255) * 2 - 1
    const nz = (normalPixels[idx + 2] / 255) * 2 - 1

    if (exaggeration !== 1) {
      const sx = (nx / nz) * exaggeration
      const sy = (ny / nz) * exaggeration
      const len = Math.sqrt(sx * sx + sy * sy + 1) || 1
      nx = sx / len
      ny = sy / len
    }

    const rx = nx * cosR + ny * sinR
    const ry = -nx * sinR + ny * cosR

    const u = rx * 0.5 + 0.5
    const v = ry * 0.5 + 0.5
    const mx = Math.min(matcap.width - 1, Math.max(0, Math.round(u * (matcap.width - 1))))
    const my = Math.min(matcap.height - 1, Math.max(0, Math.round(v * (matcap.height - 1))))
    const mIdx = (my * matcap.width + mx) * 4

    out[idx] = matcap.data[mIdx]
    out[idx + 1] = matcap.data[mIdx + 1]
    out[idx + 2] = matcap.data[mIdx + 2]
    out[idx + 3] = 255
  }
  return out
}
