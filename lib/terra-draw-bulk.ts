// Adding many features to Terra Draw without holding the main thread.
//
// Terra Draw (1.37, and still 1.42.1) answers every change of its store, an addFeatures
// included, by copying the whole store (JSON.parse(JSON.stringify), its
// `copyAll`) and splitting the copy into the changed and the unchanged
// features with `ids.includes(feature.id)` for each one: for the adapter's
// render. Adding n features to a store of N costs O(N) copies and O(N * n)
// comparisons, so 50,000 points in one call held the main thread 3.5 s, and
// in chunks of 1,000 the cost only spread (651 ms for the last chunk, 7.9 s in
// all; lib/drawing-import.bench.ts).
//
// addFeaturesQuietly makes that copy empty for the length of one synchronous
// addFeatures: the store is filled, validated and indexed as usual, and the
// render it would have fed is skipped. The caller must then (1) keep the
// adapter from drawing what it is handed meanwhile (empty lists; the
// adapter's beginBulk / endBulk), (2) keep its own 'change' listeners from
// reading the snapshot inside that call (getSnapshot is copyAll too), and
// (3) cause one full render at the end (a restyle does it). Nothing else runs
// during the call: it is synchronous. If Terra Draw's internals change (no
// `_store.copyAll`), it is a plain addFeatures.
import type { TerraDraw } from "terra-draw"
import { yieldToMain } from "./drawing-import-client"

/** From this many features a drawing load shows its progress in a toast
 *  (TerraDrawSystem.tsx's loadIntoDraw). Back to 5,000 on 2026-12-14 (25,000
 *  for a day): the toast now updates in place, so it costs nothing to show. */
export const LOAD_PROGRESS_MIN = 5_000
export const showsLoadProgress = (count: number): boolean => count >= LOAD_PROGRESS_MIN

/** Resolves once the page has painted: a toast pushed just before is on
 *  screen before the synchronous work that follows. */
export function nextPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") return yieldToMain()
  return new Promise((resolve) => requestAnimationFrame(() => { void yieldToMain().then(resolve) }))
}

type AddResult = ReturnType<TerraDraw["addFeatures"]>
type Store = { copyAll?: () => unknown[] }

export function addFeaturesQuietly(draw: TerraDraw, features: Parameters<TerraDraw["addFeatures"]>[0]): AddResult {
  const store = (draw as unknown as { _store?: Store })._store
  if (!store || typeof store.copyAll !== "function") return draw.addFeatures(features)
  const own = Object.prototype.hasOwnProperty.call(store, "copyAll")
  const copyAll = store.copyAll
  store.copyAll = () => []
  try {
    return draw.addFeatures(features)
  } finally {
    if (own) store.copyAll = copyAll
    else delete store.copyAll
  }
}

export interface ChunkedAddResult {
  /** Features Terra Draw took (valid), and those it refused (its reasons in the console). */
  added: number
  refused: number
  /** The longest addFeatures call, ms (what one task held the thread). */
  longestMs: number
}

/** Adds `chunks` in order, one addFeatures each, giving the thread back
 *  between them. `onProgress` gets the running count after each chunk.
 *  Stops (throws) when `isCurrent` says the instance was replaced or when
 *  Terra Draw was stopped (what was added stays). `quiet` (default true) uses addFeaturesQuietly:
 *  see this module's header for what the caller then owes. */
export async function addFeaturesInChunks(
  draw: TerraDraw,
  chunks: readonly Parameters<TerraDraw["addFeatures"]>[0][],
  opts: {
    onProgress?: (done: number) => void
    isCurrent?: () => boolean
    quiet?: boolean
    /** Runs around each addFeatures (the caller mutes its adapter there). */
    wrap?: (add: () => AddResult) => AddResult
    yieldFn?: () => Promise<void>
  } = {},
): Promise<ChunkedAddResult> {
  const quiet = opts.quiet ?? true
  const yieldFn = opts.yieldFn ?? yieldToMain
  let added = 0, refused = 0, done = 0, longestMs = 0
  const reasons = new Map<string, number>()
  for (let i = 0; i < chunks.length; i++) {
    if (opts.isCurrent && !opts.isCurrent()) throw new Error("the drawing was reset while loading")
    if (!draw.enabled) throw new Error("the drawing tools were stopped while loading")
    const t0 = performance.now()
    const add = () => (quiet ? addFeaturesQuietly(draw, chunks[i]) : draw.addFeatures(chunks[i]))
    const results = opts.wrap ? opts.wrap(add) : add()
    longestMs = Math.max(longestMs, performance.now() - t0)
    for (const r of results) {
      if (r.valid) added++
      else { refused++; const k = r.reason ?? "invalid"; reasons.set(k, (reasons.get(k) ?? 0) + 1) }
    }
    done += chunks[i].length
    opts.onProgress?.(done)
    if (i < chunks.length - 1) await yieldFn()
  }
  if (refused) console.warn(`[TerraDraw] ${refused} feature(s) refused:`, Object.fromEntries(reasons))
  return { added, refused, longestMs }
}
