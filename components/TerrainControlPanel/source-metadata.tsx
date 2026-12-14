// Everything a custom source carries, as rows: for the row's info button
// (edit mode off) and for Source info's active basemaps. Nothing is hidden:
// a field the source has is a field shown, URLs as links.
import type React from "react"
import { useEffect, useState } from "react"
import { useAtomValue } from "jotai"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Check, Copy, Maximize2 } from "lucide-react"
import { pushToast } from "@/components/ui/toast"
import { shownTileUrls, DEFAULT_TILE_SERVICE, type TileUrlRef } from "@/lib/source-tile-urls"
import { sourceGsd, gsdText } from "@/lib/gsd"
import { tileServerUrlAtom, titilerEndpointAtom, useCogProtocolVsTitilerAtom } from "@/lib/settings-atoms"
import { TITILER_CACHE_KEY } from "@/lib/titiler-health"
import { isCellRoutedUrl } from "@/lib/vrt-protocol"
import { getRegisteredLocalFile, isLocalFileUrl, localFileId } from "@/lib/local-file-store"
import { CiteCopyButton, hasCitation, withLibraryCitation } from "./source-cite"
import { doiUrl, bareDoi } from "@/lib/source-schema"
import { Tip } from "@/components/ui/tooltip"

const LABELS: Record<string, string> = {
  name: "Name", type: "Type", url: "URL", description: "Description", role: "Role", stack: "Stack", provider: "Provider",
  resolutionM: "Resolution (m)", bulkResolutionM: "Bulk resolution (m)", maxzoom: "Max zoom", minzoom: "Min zoom", tileSize: "Tile size",
  bounds: "Extent (W, S, E, N)", infoUrl: "Page", licenseUrl: "Licence", attribution: "Attribution", opacity: "Opacity (%)",
  encoding: "Encoding", scheme: "Scheme", cogViaTitiler: "Through TiTiler", nodataFloor: "Nodata floor", nodataFill: "Nodata fill",
  linkedTerrainId: "Linked terrain", linkedBasemapId: "Linked basemap", diffMinuendId: "Difference: minuend", diffSubtrahendId: "Difference: subtrahend",
  transient: "Transient (from a timeline pick)", loadWithSamples: "In the library sample set", coordinates: "Image corners", georef: "Georeference",
}
// citation and doi are one "Cite" row of their own (SourceCite).
const SKIP = new Set(["id", "citation", "doi"])
const isUrl = (v: unknown) => typeof v === "string" && /^https?:\/\//.test(v)

/** A URL to copy: read-only, selectable, with a copy button (the tile
 *  service's rows look the same). */
export const CopyableUrl: React.FC<{ value: string; label: string }> = ({ value, label }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      pushToast({ key: "clipboard", tone: "alert", title: "Could not copy to the clipboard", body: "The browser refused the write. Select the text and copy it by hand." })
    }
  }
  return (
    <div className="flex items-center gap-1 min-w-0">
      <input readOnly value={value} title={value} onFocus={(e) => e.currentTarget.select()}
        className="flex-1 min-w-0 h-6 rounded-md border border-border bg-muted/30 px-1.5 font-mono text-[11px] truncate cursor-text" />
      <Tip content={copied ? "Copied" : "Copy"}><Button variant="ghost" size="sm" className="h-6 w-6 p-0 shrink-0 cursor-pointer" onClick={copy} aria-label={`Copy the ${label}`}>
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </Button></Tip>
    </div>
  )
}

/** A source's tile addresses (lib/source-tile-urls.ts), as rows of a
 *  <dl>: its own (XYZ template, WMS, WMTS, COG, PMTiles...) and, when that
 *  is not already a plain tile address (shownTileUrls), the tile service's
 *  (Settings > Tile service's address), each with a copy button,
 *  or the reason there is none (a key, a signed URL, the app's own scheme,
 *  a file on this computer). `grid`: the rows as the dialog's two-column
 *  grid; false: stacked (a popover, a card). */
export const TileUrlRows: React.FC<{ tileRef: TileUrlRef; grid?: boolean }> = ({ tileRef, grid = true }) => {
  const base = useAtomValue(tileServerUrlAtom) || DEFAULT_TILE_SERVICE
  const rows = shownTileUrls(tileRef, base)
  return (
    <>
      {rows.map((r) => (
        <div key={r.id} className={grid ? "contents" : "space-y-0.5 min-w-0"}>
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="min-w-0 space-y-0.5">
            {r.value
              ? <CopyableUrl value={r.value} label={r.id === "own" ? "tile URL" : "tile service URL"} />
              : <p className="italic text-muted-foreground break-words">none</p>}
            <p className="text-[10px] text-muted-foreground break-words">{r.note}</p>
          </dd>
        </div>
      ))}
    </>
  )
}

// What the raster file says about itself, beyond the source record: its
// size in pixels and its CRS (Jonathan, 2026-10-12: "under GSD, the raster
// size NX x NY, and the CRS if fetchable"). A file titiler serves (a pinned
// COG, a VRT, or every COG while the protocol setting is titiler) answers
// through /cog/info (width, height, crs as an OGC URI); the others through
// the file's own header with geotiff.js: a remote COG by range requests, a
// local one from its File. Null until known, or when there is no file.
// A failed read is shown too (Jonathan, 2026-10-12: a basemap COG whose
// file had gone showed nothing, and nothing said why): the row then
// carries the reason, titiler's detail or the fetch error.
type RasterInfo = { width: number; height: number; crs: string | null } | { error: string }

/** "http://www.opengis.net/def/crs/EPSG/0/4083" or "EPSG:4083" → "EPSG:4083". */
const crsLabel = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null
  const m = v.match(/EPSG\/(?:[\d.]+\/)?(\d+)$/i) ?? v.match(/EPSG:(\d+)/i)
  return m ? `EPSG:${m[1]}` : v
}

function useRasterInfo(source: Record<string, any>): RasterInfo | null {
  const titilerEndpoint = useAtomValue(titilerEndpointAtom)
  const viaProtocol = useAtomValue(useCogProtocolVsTitilerAtom)
  const [info, setInfo] = useState<RasterInfo | null>(null)
  const { type, url, cogViaTitiler } = source
  useEffect(() => {
    setInfo(null)
    if (!(type === "cog" || type === "vrt" || type === "cog-local") || typeof url !== "string") return
    if (type === "vrt" && isCellRoutedUrl(url)) return // thousands of cells, no single raster to describe
    let cancelled = false
    const done = (r: RasterInfo | null) => { if (!cancelled && r) setInfo(r) }
    const throughTitiler = type === "vrt" || (type === "cog" && (cogViaTitiler || !viaProtocol))
    const fail = (e: unknown) => done({ error: e instanceof Error ? e.message : String(e) })
    if (throughTitiler) {
      fetch(`${titilerEndpoint}/cog/info?${TITILER_CACHE_KEY}&url=${encodeURIComponent(url)}`)
        .then(async (r) => {
          const d = await r.json().catch(() => null)
          // titiler answers 500 with the file's own failure in `detail`
          // ("HTTP response code: 404" for a file that is gone).
          if (!r.ok) throw new Error(`titiler ${r.status}${d?.detail ? `: ${d.detail}` : ""}`)
          return d
        })
        .then((d) => done(d && Number.isFinite(d.width) && Number.isFinite(d.height) ? { width: d.width, height: d.height, crs: crsLabel(d.crs) } : { error: "titiler gave no size" }))
        .catch(fail)
    } else {
      (async () => {
        const geotiff = await import("geotiff")
        const file = isLocalFileUrl(url) ? getRegisteredLocalFile(localFileId(url)) : null
        if (isLocalFileUrl(url) && !file) return
        const tiff = file ? await geotiff.fromBlob(file) : await geotiff.fromUrl(url)
        const image = await tiff.getImage()
        const keys = (image.getGeoKeys() ?? {}) as Record<string, number | undefined>
        const epsg = keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey
        done({ width: image.getWidth(), height: image.getHeight(), crs: epsg ? `EPSG:${epsg}` : null })
      })().catch(fail)
    }
    return () => { cancelled = true }
  }, [type, url, cogViaTitiler, viaProtocol, titilerEndpoint])
  return info
}

/** `raster`: the dialog reads it once (for its title pill) and hands it
 *  down; the rows read it themselves elsewhere. */
export const SourceMetadataRows: React.FC<{
  source: Record<string, any>; className?: string; raster?: RasterInfo | null
  /** What the record is, for its tile addresses (default "raster"). */
  kind?: "raster" | "terrain" | "vector"
  /** The tile addresses of a source that is not a plain record (a dated
   *  source at a date, a built-in basemap); default: the record's own. */
  tileRef?: TileUrlRef
}> = ({ source: record, className, raster: given, kind = "raster", tileRef }) => {
  const source = withLibraryCitation(record)
  const keys = Object.keys(source).filter((k) => !SKIP.has(k) && source[k] !== undefined && source[k] !== null && source[k] !== "")
  const gsd = sourceGsd(source)
  const own = useRasterInfo(given === undefined ? source : {})
  const raster = given === undefined ? own : given
  // A georeferenced IIIF map (Allmaps): its url is a Georeference
  // Annotation, and Allmaps' tile server serves the same map warped as XYZ
  // (allmaps.xyz takes any annotation URL: the Tile URL row), the address
  // QGIS or another viewer opens. Both copyable.
  const annotation = source.type === "iiif" && isUrl(source.url) ? (source.url as string) : null
  return (
    <dl className={className ?? "grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs"}>
      {gsd && (
        <div className="contents">
          <dt className="text-muted-foreground">Ground resolution</dt>
          <dd className="min-w-0 break-words">{gsdText(gsd)}{gsd.estimated ? " — estimated from the max zoom" : ""}</dd>
        </div>
      )}
      {raster && "error" in raster && (
        <div className="contents">
          <dt className="text-muted-foreground">Raster size</dt>
          <dd className="min-w-0 break-words text-destructive">not readable: {raster.error}</dd>
        </div>
      )}
      {raster && "width" in raster && (
        <div className="contents">
          <dt className="text-muted-foreground">Raster size</dt>
          <dd className="min-w-0 break-words tabular-nums">{raster.width.toLocaleString()} × {raster.height.toLocaleString()} px</dd>
        </div>
      )}
      {raster && "crs" in raster && raster.crs && (
        <div className="contents">
          <dt className="text-muted-foreground">CRS</dt>
          <dd className="min-w-0 break-words">{raster.crs}</dd>
        </div>
      )}
      {hasCitation(source) && (
        <div className="contents">
          <dt className="text-muted-foreground">Cite</dt>
          <dd className="min-w-0 break-words space-y-0.5">
            {source.citation && <p>{source.citation}</p>}
            <p className="flex flex-wrap items-center gap-x-2">
              {source.doi && <a href={doiUrl(source.doi)} target="_blank" rel="noopener noreferrer" className="underline break-all">doi:{bareDoi(source.doi)}</a>}
              <CiteCopyButton citation={source.citation} doi={source.doi} />
            </p>
          </dd>
        </div>
      )}
      <TileUrlRows tileRef={tileRef ?? { kind, source }} />
      {annotation && (
        <>
          <div className="contents">
            <dt className="text-muted-foreground">Annotation</dt>
            <dd className="min-w-0 space-y-0.5">
              <CopyableUrl value={annotation} label="annotation URL" />
              <a href={`https://viewer.allmaps.org/?url=${encodeURIComponent(annotation)}`} target="_blank" rel="noopener noreferrer" className="text-[10px] underline">Open in the Allmaps viewer</a>
            </dd>
          </div>
        </>
      )}
      {keys.filter((k) => !(annotation && k === "url")).map((k) => {
        const v = source[k]
        const text = Array.isArray(v) ? v.map((x) => (typeof x === "number" ? +x.toFixed(5) : x)).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v)
        return (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{LABELS[k] ?? k}</dt>
            <dd className={isUrl(v) ? "min-w-0 break-all" : "min-w-0 break-words"}>{isUrl(v) ? <a href={v} target="_blank" rel="noopener noreferrer" className="underline">{v}</a> : text}</dd>
          </div>
        )
      })}
    </dl>
  )
}

/** The details dialog behind a source row's info button. */
export const SourceMetadataDialog: React.FC<{
  source: Record<string, any> | null
  onClose: () => void
  onFit?: (source: any) => void
  /** Below the rows: a terrain source's GDAL access (SourceGdalAccess). */
  extra?: React.ReactNode
  kind?: "raster" | "terrain" | "vector"
  tileRef?: TileUrlRef
  /** Under the title; default: the custom sources' wording. */
  description?: string
}> = ({ source, onClose, onFit, extra, kind, tileRef, description }) => {
  const raster = useRasterInfo(source ?? {})
  const unreadable = raster && "error" in raster
  return (
  <Dialog open={!!source} onOpenChange={(o) => { if (!o) onClose() }}>
    <DialogContent className="sm:max-w-lg max-h-[80vh] overflow-y-auto overflow-x-hidden">
      {/* min-w-0: the dialog is a grid, and a grid item's automatic minimum
          width is its min-content, which for a nowrap (truncate) title is the
          whole title; the column then grew past the dialog and every row
          overflowed with it. pr-6 keeps the title off the close button. */}
      <DialogHeader className="min-w-0 pr-6">
        <DialogTitle className="flex items-center gap-2 min-w-0">
          <span className="truncate min-w-0">{source?.name ?? "Source"}</span>
          {/* A file that cannot be read is said at the top, not only in a
              row below (Jonathan, 2026-10-12: "a red pill next to the
              title"); the row carries the reason. */}
          {unreadable && <Tip content={raster.error}><span className="shrink-0 rounded-full bg-destructive/15 text-destructive px-2 py-0.5 text-[11px] font-medium">file not readable</span></Tip>}
        </DialogTitle>
        <DialogDescription>{description ?? "Everything this source carries. Switch the sources' edit mode on to change it."}</DialogDescription>
      </DialogHeader>
      {source && <SourceMetadataRows source={source} raster={raster} kind={kind} tileRef={tileRef} />}
      {source && extra && <div className="text-sm min-w-0">{extra}</div>}
      {source && onFit && (source.bounds || ["cog", "cog-local", "vrt", "tilejson"].includes(source.type)) && (
        <Button size="sm" variant="outline" className="cursor-pointer self-start" onClick={() => { onFit(source); onClose() }}><Maximize2 className="h-3.5 w-3.5 mr-1" />Zoom to its extent</Button>
      )}
    </DialogContent>
  </Dialog>
  )
}

/** State helper: which source's dialog is open. */
export function useSourceInfoDialog() {
  const [infoId, setInfoId] = useState<string | null>(null)
  return { infoId, open: (id: string) => setInfoId(id), close: () => setInfoId(null) }
}
