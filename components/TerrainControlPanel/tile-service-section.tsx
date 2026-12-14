import { stateField, type AppState } from "@/lib/app-state"
import type React from "react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useAtom, useAtomValue } from "jotai"
import { Check, Copy, Loader2, RefreshCw } from "lucide-react"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { pushToast } from "@/components/ui/toast"
import { customBasemapSourcesAtom, customTerrainSourcesAtom, customVectorSourcesAtom, tileServerUrlAtom, tileUrlsBetaEnabledAtom } from "@/lib/settings-atoms"
import { makePortableShareUrl } from "@/lib/portable-share-url"
import { catalogBasemap, isCatalogBasemapId } from "@/lib/timeline-catalogs"
import { fillTemplate, tileAt, tileServiceRows, type MapSourceRef, type TileServiceRow, type TileServiceView } from "@/lib/tile-service-urls"
import { builtinBasemap } from "@/lib/basemap-sources"
import { findTerrainSource } from "@/lib/terrain-catalog"
import { findVectorSource } from "@/lib/vector-sources"
import { GRID_LAYOUTS, sourceFieldName, viewFieldName, type GridLayoutId, type ViewId } from "@/lib/grid-layouts"
import { cn } from "@/lib/utils"
import { Tip, TruncTip } from "@/components/ui/tooltip"

import { DEFAULT_TILE_SERVICE } from "@/lib/source-tile-urls"
export { DEFAULT_TILE_SERVICE }

type TestState = { status: "testing" } | { status: "ok"; detail: string } | { status: "error"; detail: string }

/** Settings > Tile service > Client: the service's address (also read by Share's
 *  QGIS project) and, with the beta switched on, the tile addresses that
 *  draw the current view, read from the service's /view. */
export const TileServiceSettings: React.FC<{ state: AppState }> = ({ state }) => {
  const [tileServerUrl, setTileServerUrl] = useAtom(tileServerUrlAtom)
  const beta = useAtomValue(tileUrlsBetaEnabledAtom)
  return (
    <div className="space-y-3 min-w-0">
      <div className="flex flex-col gap-1 min-w-0">
        <div className="flex gap-2 min-w-0">
          <Label className="flex-1 min-w-0" htmlFor="tile-server-url">Address</Label>
          <Input className="flex-2 min-w-0 cursor-text font-mono text-xs" id="tile-server-url" type="text" placeholder={DEFAULT_TILE_SERVICE} value={tileServerUrl} onChange={(e) => setTileServerUrl(e.target.value.trim())} />
        </div>
        <span className="text-xs text-muted-foreground break-words">
          A Terrain Viewer tile service: the one on this computer (desktop app, QGIS plugin), or a remote one. When it
          answers, Share offers the view as a QGIS project whose layers it serves.
        </span>
      </div>
      {beta ? (
        <TileUrlList base={(tileServerUrl || DEFAULT_TILE_SERVICE).replace(/\/+$/, "")} state={state} />
      ) : (
        <p className="text-xs text-muted-foreground break-words">
          Switch on <span className="font-semibold text-foreground">Tile service URLs</span> in Beta to list the tile
          addresses of the current view (each mode, the blend, quantized mesh, the basemap and old maps), to paste
          into QGIS, Cesium or a desktop 3D app.
        </p>
      )}
    </div>
  )
}

const TileUrlList: React.FC<{ base: string; state: AppState }> = ({ base, state }) => {
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const customBasemapSources = useAtomValue(customBasemapSourcesAtom)
  const customVectorSources = useAtomValue(customVectorSourcesAtom)
  const [view, setView] = useState<TileServiceView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [tests, setTests] = useState<Record<string, TestState>>({})

  // The app's link as the service reads it: the user's own sources by URL
  // (as Share's portable link), and the terrain and basemap ids the URL
  // leaves out when they are the defaults.
  const link = useMemo(() => {
    if (typeof window === "undefined") return ""
    const url = new URL(makePortableShareUrl(window.location.href, customTerrainSources, customBasemapSources).url)
    const p = url.searchParams
    if (!p.has("sourceA") && !p.has("terrainSourceA") && state?.sourceA) p.set("sourceA", state.sourceA)
    if (!p.has("basemapSource") && state?.basemapSource) p.set("basemapSource", state.basemapSource)
    return url.toString()
    // Read again on Refresh: the URL is the window's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customTerrainSources, customBasemapSources, state?.sourceA, state?.basemapSource, nonce])

  useEffect(() => {
    if (!link) return
    const controller = new AbortController()
    let cancelled = false
    const timer = setTimeout(() => controller.abort(), 15000)
    const started = performance.now()
    let settle: ReturnType<typeof setTimeout> | undefined
    setLoading(true); setError(null); setTests({})
    fetch(`${base}/view?url=${encodeURIComponent(link)}`, { signal: controller.signal, headers: { accept: "application/json" } })
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`)
        const answer = await r.json()
        if (!cancelled) setView(answer)
      })
      .catch((e) => { if (!cancelled) { setView(null); setError(e?.name === "AbortError" ? "no answer within 15 s" : String(e?.message ?? e)) } })
      // A local service answers in a few ms: keep the refresh icon spinning
      // for one turn at least, so a click visibly runs the check.
      .finally(() => {
        clearTimeout(timer)
        if (!cancelled) settle = setTimeout(() => { if (!cancelled) setLoading(false) }, Math.max(0, 600 - (performance.now() - started)))
      })
    return () => { cancelled = true; clearTimeout(timer); clearTimeout(settle); controller.abort() }
    // nonce: Refresh checks again even when the view's link is unchanged
    // (the link alone left the effect, and the spinner, idle).
  }, [base, link, nonce])

  // The sources on the map, view by view (a split's views B-H have their
  // own basemap and overlays with basemapPerView on): the terrain, the
  // basemap, the raster overlays, the vector overlays. Old maps get their
  // own tile server's address, the rest the address QGIS opens directly
  // when it has a provider for it. One row per source, labeled with the
  // first view it is in.
  const mapSources = useMemo((): MapSourceRef[] => {
    if (!state) return []
    const split = !!state.splitStyle && state.splitStyle !== "off"
    const layout = (state.splitStyle === "overlay" ? "2x1" : state.gridLayout) as GridLayoutId
    const views: ViewId[] = split ? (GRID_LAYOUTS[layout] ?? GRID_LAYOUTS["2x1"]).grid.flat() : ["A"]
    const perView = state.basemapPerView !== false
    const findRaster = (id: string) => customBasemapSources.find((s) => s.id === id) ?? (isCatalogBasemapId(id) ? catalogBasemap(id) : undefined) ?? builtinBasemap(id)
    const seen = new Set<string>()
    const out: MapSourceRef[] = []
    const add = (kind: MapSourceRef["kind"], source: MapSourceRef["source"] | undefined, where: string, v: ViewId) => {
      if (!source || seen.has(`${kind}:${source.id}`)) return
      seen.add(`${kind}:${source.id}`)
      const prefix = split ? `View ${v} ${where}` : where.charAt(0).toUpperCase() + where.slice(1)
      out.push({ kind, source, prefix })
    }
    for (const v of views) add("terrain", findTerrainSource(stateField(state, sourceFieldName(v)) ?? state.sourceA, customTerrainSources), "terrain", v)
    for (const v of views) {
      if (state.showRasterBasemap !== false) {
        const id = stateField(state, viewFieldName(v, "basemapSource", perView)) ?? state.basemapSource
        if (typeof id === "string" && id) add("raster", findRaster(id), "basemap", v)
      }
      const overlayIds: string[] = (perView && v !== "A" ? stateField(state, `overlayBasemapIds${v}`) : state.overlayBasemapIds) ?? []
      for (const id of overlayIds) add("raster", findRaster(id), "overlay", v)
      const vectorIds: string[] = (perView && v !== "A" ? stateField(state, `vectorOverlayIds${v}`) : state.vectorOverlayIds) ?? []
      for (const id of vectorIds) add("vector", findVectorSource(id, customVectorSources), "vector overlay", v)
    }
    return out
  }, [state, customBasemapSources, customTerrainSources, customVectorSources])

  const rows = useMemo(() => (view ? tileServiceRows(base, view, mapSources) : []), [base, view, mapSources])

  const testAll = useCallback(async () => {
    const t = tileAt(Number(state?.lat) || 0, Number(state?.lng) || 0, Number(state?.zoom) || 2)
    const testable = rows.filter((r) => r.template && r.kind !== "native")
    setTests(Object.fromEntries(testable.map((r) => [r.id, { status: "testing" } as TestState])))
    await Promise.all(testable.map(async (r) => {
      const url = r.kind === "qm" ? r.template! : fillTemplate(r.template!, t)
      const started = performance.now()
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(60000) })
        const ms = Math.round(performance.now() - started)
        const engine = res.headers.get("x-tv-engine")
        const result: TestState = res.ok
          ? { status: "ok", detail: `${res.status}, ${ms} ms${engine ? `, ${engine} engine` : ""}` }
          : { status: "error", detail: `${res.status} ${(await res.text()).slice(0, 160)}` }
        setTests((prev) => ({ ...prev, [r.id]: result }))
      } catch (e) {
        setTests((prev) => ({ ...prev, [r.id]: { status: "error", detail: e instanceof Error && e.name === "TimeoutError" ? "no answer within 60 s" : e instanceof Error ? e.message : String(e) } }))
      }
    }))
  }, [rows, state?.lat, state?.lng, state?.zoom])

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <h4 className="text-sm font-semibold flex-1 min-w-0 break-words">Tile addresses of this view</h4>
        <Tip content="Read the view again"><Button variant="outline" size="sm" className="h-7 text-xs shrink-0 cursor-pointer" disabled={loading} onClick={() => setNonce((n) => n + 1)} aria-label="Read the view again">
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </Button></Tip>
        <Tip content="Fetch one tile of each address at the center of the view"><Button variant="outline" size="sm" className="h-7 text-xs shrink-0 cursor-pointer" disabled={loading || !rows.some((r) => r.template)} onClick={testAll}>
          Test
        </Button></Tip>
      </div>
      {error && (
        <p className="text-xs text-destructive break-words">
          The tile service at <span className="font-mono">{base}</span> does not answer ({error}). Start it (desktop app:
          Settings, Tile service, Service; or <span className="font-mono">docker run -p 3400:3400 ghcr.io/iconem/terrain-viewer-tiles</span>) or set its address above.
        </p>
      )}
      {!error && !loading && view && rows.length === 0 && (
        <p className="text-xs text-muted-foreground">No terrain mode and no basemap on: nothing to serve.</p>
      )}
      {!error && view && !(view.active ?? []).some((m) => m !== "basemap") && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">No terrain mode is on: only the terrain and the imagery are listed.</p>
      )}
      <ul className="space-y-1.5 min-w-0">
        {rows.map((r) => (
          <li key={r.id} className="min-w-0 space-y-1.5">
            {r.separatorBefore && <div role="separator" className="border-t border-border mt-2.5 mb-2" />}
            <UrlRow row={r} test={tests[r.id]} />
          </li>
        ))}
      </ul>
      {view && (
        <p className="text-[11px] text-muted-foreground break-words">
          Raster rows are 256 px XYZ tiles ({"{y}"}@2x for 512). Each address keeps the view's settings; API keys are never
          part of them. Flat, north-up tiles only: 3D, tilted and split views are not tiles. A row tagged QGIS is the
          source's own address, for QGIS to open with that layer type rather than through the tile service.
        </p>
      )}
    </div>
  )
}

const UrlRow: React.FC<{ row: TileServiceRow; test?: TestState }> = ({ row, test }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (!row.template) return
    try {
      await navigator.clipboard.writeText(row.template)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      pushToast({ key: "clipboard", tone: "alert", title: "Could not copy to the clipboard", body: "The browser refused the write. Select the text and copy it by hand." })
    }
  }
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex items-center gap-2 min-w-0">
        <TruncTip content={row.label}><span className="text-xs font-medium flex-1 min-w-0 truncate">{row.label}</span></TruncTip>
        {row.qgis && (
          <TruncTip content={`Open in QGIS as: ${row.qgis}`}><span className="text-[10px] shrink-0 max-w-[50%] truncate rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
            QGIS: {row.qgis}
          </span></TruncTip>
        )}
        {test && (
          <TruncTip content={test.status === "testing" ? "Fetching one tile" : test.detail}><span
            className={cn("text-[10px] shrink-0 max-w-[45%] truncate", test.status === "ok" ? "text-green-600 dark:text-green-400" : test.status === "error" ? "text-destructive" : "text-muted-foreground")}
          >
            {test.status === "testing" ? <Loader2 className="h-3 w-3 animate-spin inline" /> : test.status === "ok" ? `OK, ${test.detail}` : `Error: ${test.detail}`}
          </span></TruncTip>
        )}
      </div>
      {row.template ? (
        <div className="flex items-center gap-1 min-w-0">
          <input
            readOnly
            value={row.template}
            title={row.template}
            onFocus={(e) => e.currentTarget.select()}
            className="flex-1 min-w-0 h-7 rounded-md border border-border bg-muted/30 px-2 font-mono text-[11px] truncate cursor-text"
          />
          <Tip content={copied ? "Copied" : "Copy"}><Button variant="ghost" size="sm" className="h-7 w-7 p-0 shrink-0 cursor-pointer" onClick={copy} aria-label={`Copy ${row.label}`}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button></Tip>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground italic break-words">Not served by the tile service{row.note ? `: ${row.note}` : ""}</p>
      )}
      {row.template && row.note && <p className="text-[10px] text-muted-foreground break-words">{row.note}</p>}
    </div>
  )
}
