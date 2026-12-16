import { pushToast } from "@/components/ui/toast"
import { openSettingsAt } from "./toast-actions"
import { isSettingsStreamingOpenAtom } from "./settings-atoms"

// Sources that are not already Web Mercator tiles — a COG in a national CRS, a
// VRT, a raw WMS — are reprojected per tile by titiler (see source-builder.ts).
// That happens inside a plain tile URL template, so when the endpoint is down,
// blocked by a network, or simply mistyped in Settings, maplibre reports a
// string of failed tile requests and the layer renders nothing. Nothing in the
// UI ever says "the reprojection service is unreachable", and the source itself
// is usually fine.
//
// A one-shot probe of titiler's own /healthz is a cheap, unambiguous answer:
// either the endpoint is there or it is not, no guessing from tile failures.

const checked = new Map<string, boolean>()

/** Probes `endpoint` once per distinct value per session and toasts if it is
 *  unreachable. Call it when a source that NEEDS titiler becomes active.
 *  Never throws, and never toasts twice for the same endpoint. */
export async function ensureTitilerReachable(endpoint: string): Promise<boolean> {
  const base = endpoint.replace(/\/+$/, "")
  if (!base) return false
  const cached = checked.get(base)
  if (cached !== undefined) return cached

  // Optimistic placeholder so several sources activating in the same tick
  // fire one probe between them rather than one each.
  checked.set(base, true)
  const ok = await probeTitiler(base)
  checked.set(base, ok)

  if (!ok) {
    pushToast({
      key: "titiler-unreachable",
      tone: "warn", title: "Reprojection service unreachable",
      body: `This source is not in Web Mercator, so its tiles are reprojected by titiler at ${base} — which is not answering. The layer will stay blank. Settings → Streaming Settings lets you point at another endpoint.`,
      duration: 12000,
      action: { label: "Open Streaming Settings", onClick: () => openSettingsAt(isSettingsStreamingOpenAtom) },
    })
  }
  return ok
}

/** Is the titiler at `base` answering? Exported for the tests.
 *
 *  The CORS probe carries TITILER_CACHE_KEY: titiler.xyz's CloudFront caches
 *  /healthz like any tile, with the Access-Control-Allow-Origin of whoever
 *  asked first (or none, for a request without Origin), and a cached copy
 *  without the header is a CORS error in the browser, read as "unreachable"
 *  while the tiles draw (the false toast of 2026-12-14). Should the CORS
 *  request still fail, a no-cors request tells a host that answers (an opaque
 *  response) from one that does not (a network error): only the second is
 *  unreachable. */
export async function probeTitiler(base: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  // A hung endpoint is as broken as a refused one, and the default has no
  // timeout at all.
  try {
    const res = await fetchImpl(`${base}/healthz?${TITILER_CACHE_KEY}`, { signal: AbortSignal.timeout(8000) })
    // An answer that is not a healthy titiler (a 5xx, a 404 from a mistyped
    // endpoint) is as unusable as no answer.
    return res.ok
  } catch {
    // CORS refusal or network error: the no-cors request tells them apart.
  }
  try {
    await fetchImpl(`${base}/healthz`, { mode: "no-cors", signal: AbortSignal.timeout(8000) })
    return true
  } catch {
    return false
  }
}

/** Does this source get its tiles reprojected by titiler?
 *
 *  Mirrors buildRasterTileSource's own switch exactly: cog / vrt / wms-raw go
 *  through titiler unless the client-side protocol is handling them, and a
 *  source flagged `cogViaTitiler` (a non-Mercator file, or a host the
 *  in-browser reader cannot Range-request) is pinned to titiler regardless of
 *  the global preference. Everything else is a plain tile template or a
 *  browser-side protocol and never touches the endpoint. */
export function needsTitiler(
  source: { type?: string; cogViaTitiler?: boolean } | undefined,
  useCogProtocolVsTitiler: boolean,
): boolean {
  if (!source?.type) return false
  if (!["cog", "vrt", "wms-raw"].includes(source.type)) return false
  // cog-local is always read in-browser (there is no URL for titiler to fetch).
  return !(useCogProtocolVsTitiler && !source.cogViaTitiler)
}

// titiler.xyz sits behind a CloudFront cache that stores each tile with the
// Access-Control-Allow-Origin of whichever site asked first, for an hour, and
// does not vary it by Origin: a tile first fetched from localhost is then
// refused to terrain-viewer.iconem.com, and the layer draws nothing. A query
// parameter naming this site keys the cache entry per origin (checked
// 2026-10-10: same tile, two values, each origin got its own header). Titiler
// ignores parameters it does not know, so a self-hosted endpoint is unaffected.
export const TITILER_CACHE_KEY = `_origin=${encodeURIComponent(globalThis.location?.host || "none")}`
