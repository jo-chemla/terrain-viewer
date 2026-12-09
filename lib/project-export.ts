// Whole-project import/export: bundles the BYOD sources, bookmarks, drawing
// layers and jotai `atomWithStorage` config settings a user might want to
// carry between browsers/machines into a single downloadable JSON file.
// Each category is optional per-export/import (see import-export-project-
// dialog.tsx's checkboxes) and reuses the same upsert-by-id merge convention
// bookmarks-section.tsx's mergeImportedBookmarks already established, so
// re-importing a previously-exported file is idempotent rather than
// duplicating everything.
//
// Deliberately reads/writes localStorage directly instead of going through
// each atom's own setter — there'd otherwise be ~20 settings atoms to import
// here just to write them, and jotai's atomWithStorage is itself a thin
// JSON-serialize wrapper over the exact same keys. Callers must reload the
// page after an import (see applyProjectImport's own note) since already-
// mounted components/atoms won't pick up a raw localStorage write on their
// own.
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate"
import type { CustomTerrainSource, CustomBasemapSource } from "./settings-atoms"
import type { Bookmark } from "./bookmarks"
import type { DrawLayer, GeoJSONFeature } from "@/components/TerrainControlPanel/TerraDrawSystem"
import { persistVectorLayerFeatures, readPersistedVectorLayerFeatures } from "./opfs-vector-store"
import { readPersistedCogFile, persistCogFile, estimateStorage, formatBytes } from "./opfs-file-store"
import { isLocalFileUrl, localFileId, getRegisteredLocalFile } from "./local-file-store"

const PROJECT_EXPORT_VERSION = 1

/** Curated jotai `atomWithStorage` keys exported/imported as "Settings" —
 *  deliberately excludes pure UI fold/scroll state (isSettings*Open,
 *  isByodOpen, sectionOpen, sidebarScroll, macroGroupOpen,
 *  bookmarksListHeight, vizModePinned, ...) and whatever the other three
 *  checkboxes already cover (customTerrainSources/customBasemapSources ->
 *  Sources, bookmarks -> Bookmarks, drawingLayers -> Drawings), keeping this
 *  bucket to values a user would actually want to carry to a new machine. */
const SETTINGS_STORAGE_KEYS = [
  "mapboxKey", "mapzenKey", "maptilerKey", "titilerEndpoint", "maxResolution",
  "licenseFilter", "highResTerrain", "cacheVizTiles", "nativeTerrainDrape",
  "terrainAnalysisAdvanced", "reliefVisualizationAdvanced",
  "useCogProtocolVsTitiler", "useClientExport", "isTransparentUi",
  "customThemes", "persistVectorLayers", "persistLocalCogs",
  "anim-resolution-key", "anim-render-quality", "anim-fps", "anim-target-size-mb",
] as const

/** Settings older project files may still hold, no longer read: skipped on
 *  import so they do not come back into this browser's storage. The Google
 *  API key had no use and left Settings on 2026-12-09. */
const RETIRED_SETTINGS_KEYS = new Set(["googleKey"])

export interface ProjectExportSelection {
  sources: boolean
  bookmarks: boolean
  drawings: boolean
  settings: boolean
  /** The current nuqs view/viz-mode state (viewport + every visualization
   *  toggle) — the same state a bookmark already captures as a query string,
   *  but for "what's on screen right now" rather than a saved point. */
  viewState: boolean
  /** Only meaningful when `sources` is also checked and at least one BYOD
   *  source is a locally-picked file (see hasLocalFileSources) — bundles
   *  each such file's raw bytes into a .zip alongside the JSON payload
   *  instead of leaving just that source's settings behind. */
  localCogs: boolean
  /** Only meaningful when `bookmarks` is also checked and at least one
   *  bookmark has a thumbnail — forces a zip archive (same
   *  `bookmarks_thumbs/<id>.jpg` layout `localCogs` already produces) purely
   *  to externalize thumbnail bytes out of project.json, independent of
   *  whether there's any local COG to bundle. See buildProjectExportArchive's
   *  `shouldZip`. */
  bookmarkThumbsInZip: boolean
}

export interface ProjectExportPayload {
  version: number
  /** Epoch ms. */
  exportedAt: number
  sources?: { customTerrainSources: CustomTerrainSource[]; customBasemapSources: CustomBasemapSource[] }
  bookmarks?: Bookmark[]
  drawings?: { layers: DrawLayer[]; features: GeoJSONFeature[] }
  settings?: Record<string, unknown>
  /** The current URL's query string (no leading "?") at export time — same
   *  shape/convention as a Bookmark's own `search` field, and parsed back
   *  the same way (lib/bookmarks.ts's parseBookmarkSearch) on import. This
   *  is a raw STRING, not a decoded object, on purpose: a search string only
   *  contains whatever fields were actually non-default when captured, so
   *  re-applying it through parseBookmarkSearch + setState only ever writes
   *  those same fields back — this is what keeps the URL compact. Passing a
   *  fully-populated object with every field explicit here instead once
   *  blew well past the URL length limit (2026-07-28: dozens of per-mode
   *  colour-ramp custom-stops arrays that are normally never written to the
   *  URL at all got written explicitly on every import). */
  viewState?: string
}

function readLocalJSON<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback
  try {
    const raw = window.localStorage.getItem(key)
    return raw == null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

function writeLocalJSON(key: string, value: unknown): void {
  window.localStorage.setItem(key, JSON.stringify(value))
}

/** Upserts by `id` — re-importing a previously-exported file updates
 *  matching entries in place instead of duplicating them, the same
 *  convention bookmarks.ts's mergeImportedBookmarks already uses. */
function mergeById<T extends { id: string }>(existing: T[], imported: T[]): T[] {
  const byId = new Map(existing.map((item) => [item.id, item]))
  for (const item of imported) byId.set(item.id, item)
  return Array.from(byId.values())
}

/** Same idea as mergeById, but for GeoJSON features whose `id` is optional
 *  (terra-draw doesn't always assign one) — id-less features are kept as-is
 *  from both sides rather than collapsed onto each other. */
function mergeFeaturesById(existing: GeoJSONFeature[], imported: GeoJSONFeature[]): GeoJSONFeature[] {
  const byId = new Map<string, GeoJSONFeature>()
  const idLess: GeoJSONFeature[] = []
  for (const f of [...existing, ...imported]) {
    if (f.id != null) byId.set(String(f.id), f)
    else idLess.push(f)
  }
  return [...byId.values(), ...idLess]
}

/** True if any exported/imported BYOD source references a browser-local file
 *  (`cog-local`) — only the OPFS best-effort byte cache and an in-memory
 *  `File` back those on the machine that added them, so a JSON export can't
 *  carry the actual bytes. The other side will need to re-select the file
 *  (existing "Re-select file…" affordance in custom-source-details.tsx)
 *  before that source renders. */
export function hasLocalFileSources(sources?: ProjectExportPayload["sources"]): boolean {
  if (!sources) return false
  return sources.customTerrainSources.some((s) => s.type === "cog-local") || sources.customBasemapSources.some((s) => s.type === "cog-local" || s.type === "image-local")
}

function buildProjectExport(
  selection: ProjectExportSelection,
  live: { bookmarks: Bookmark[]; drawingLayers: DrawLayer[]; drawingFeatures: GeoJSONFeature[]; viewState: string },
): ProjectExportPayload {
  const payload: ProjectExportPayload = { version: PROJECT_EXPORT_VERSION, exportedAt: Date.now() }

  if (selection.sources) {
    payload.sources = {
      customTerrainSources: readLocalJSON("customTerrainSources", []),
      customBasemapSources: readLocalJSON("customBasemapSources", []),
    }
  }
  if (selection.bookmarks) payload.bookmarks = live.bookmarks
  if (selection.drawings) payload.drawings = { layers: live.drawingLayers, features: live.drawingFeatures }
  if (selection.settings) {
    const settings: Record<string, unknown> = {}
    for (const key of SETTINGS_STORAGE_KEYS) {
      const value = readLocalJSON<unknown>(key, undefined)
      if (value !== undefined) settings[key] = value
    }
    payload.settings = settings
  }
  if (selection.viewState) payload.viewState = live.viewState
  return payload
}

const PROJECT_JSON_ENTRY = "project.json"

/** Subfolder holding one `<bookmark.id>.jpg` per exported bookmark that has a
 *  thumbnail, only ever created for a `localCogs` export (see
 *  buildProjectExportArchive) — a plain export has no zip wrapper at all, so
 *  its bookmarks keep their inlined base64 `thumb` as-is. In the zip case,
 *  project.json's `thumb` field is REWRITTEN to this relative path instead of
 *  duplicating the same ~100KB of image data twice (once as base64 text,
 *  ~33% larger, a second time as the raw file) —
 *  parseProjectExportArchive/applyProjectImport resolve that reference back
 *  into a real data URL on import. */
const BOOKMARK_THUMBS_DIR = "bookmarks_thumbs"

/** Subfolder holding one `<id>.cog.tiff` per bundled local COG source — kept
 *  out of the zip root so the archive reads as a real project bundle (a
 *  project.json, a bookmarks_thumbs/ folder, a local-cogs/ folder) rather
 *  than dumping large binary files next to it. */
const LOCAL_COGS_DIR = "local-cogs"

function bookmarkThumbEntryName(bookmarkId: string): string {
  return `${BOOKMARK_THUMBS_DIR}/${bookmarkId}.jpg`
}

function localCogEntryName(cogId: string): string {
  return `${LOCAL_COGS_DIR}/${cogId}.cog.tiff`
}

/** Decodes a `data:<mime>;base64,<...>` URL (the format
 *  captureBookmarkThumbnail in controls-utils.tsx produces) into raw bytes.
 *  Returns null for anything else (e.g. a future non-data-URL thumb format,
 *  or the `bookmarks_thumbs/<id>.jpg` path reference a localCogs export
 *  rewrites `thumb` to instead — see BOOKMARK_THUMBS_DIR). */
function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const match = /^data:[^;]+;base64,([\s\S]*)$/.exec(dataUrl)
  if (!match) return null
  const binary = atob(match[1])
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Inverse of dataUrlToBytes — used to resolve a `bookmarks_thumbs/<id>.jpg`
 *  path reference (see BOOKMARK_THUMBS_DIR) back into the real data URL
 *  Bookmark.thumb is expected to hold everywhere else in the app. */
function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return `data:${mime};base64,${btoa(binary)}`
}

function collectLocalCogIds(sources?: ProjectExportPayload["sources"]): string[] {
  if (!sources) return []
  const ids = new Set<string>()
  for (const s of [...sources.customTerrainSources, ...sources.customBasemapSources]) {
    if ((s.type === "cog-local" || s.type === "image-local") && isLocalFileUrl(s.url)) ids.add(localFileId(s.url))
  }
  return Array.from(ids)
}

export interface ProjectExportArchive {
  bytes: Uint8Array
  /** True when `bytes` is a zip archive (project.json + optional
   *  bookmarks_thumbs/ + optional local-cogs/) rather than a bare JSON
   *  document — true exactly when `selection.localCogs` or
   *  `selection.bookmarkThumbsInZip` was set. Callers (the export dialog) key
   *  the download's file extension/MIME off this instead of re-deriving it
   *  from `selection` themselves, so it can never drift out of sync with what
   *  `bytes` actually contains. */
  isZip: boolean
  /** cog-local source ids whose bytes actually made it into the zip. */
  bundledCogIds: string[]
  /** cog-local source ids that COULDN'T be bundled — neither this session's
   *  live registry nor the OPFS-persisted copy had them (never persisted,
   *  evicted by opfs-file-store.ts's size-capped LRU — a large Alps/region-
   *  wide DEM can easily exceed the 1.5GB store cap — OPFS unsupported, or
   *  `persistLocalCogsAtom` was off when the file was added). These sources'
   *  settings still travel via project.json; only the bytes are missing,
   *  same end state as a plain (non-localCogs) export. */
  missingCogIds: string[]
}

/** Builds the downloadable payload. Without `selection.localCogs` or
 *  `selection.bookmarkThumbsInZip` there's nothing binary worth a zip
 *  wrapper for, so this is just the bare JSON document buildProjectExport
 *  produces (bookmark thumbnails stay inlined as base64). With either set, it
 *  becomes a real zip: `project.json`, one `bookmarks_thumbs/<id>.jpg` per
 *  exported bookmark that has a thumbnail (project.json's own `thumb` field
 *  is rewritten to reference that relative path instead of duplicating the
 *  same ~100KB of image data twice — once as base64 text, ~33% larger, a
 *  second time as the raw file), and — only when `selection.localCogs` is
 *  set — one `local-cogs/<id>.cog.tiff` per locally-picked BYOD source
 *  referenced in it, read from whichever copy is freshest (this session's
 *  live registered File, falling back to the OPFS-persisted copy). Level 0
 *  (store, no deflate) since COG bytes are already large binary data not
 *  worth spending CPU trying to compress. */
export async function buildProjectExportArchive(
  selection: ProjectExportSelection,
  live: { bookmarks: Bookmark[]; drawingLayers: DrawLayer[]; drawingFeatures: GeoJSONFeature[]; viewState: string },
): Promise<ProjectExportArchive> {
  const payload = buildProjectExport(selection, live)
  const shouldZip = selection.localCogs || selection.bookmarkThumbsInZip

  if (!shouldZip) {
    return { bytes: strToU8(JSON.stringify(payload, null, 2)), isZip: false, bundledCogIds: [], missingCogIds: [] }
  }

  const entries: Record<string, Uint8Array> = {}
  const bundledCogIds: string[] = []
  const missingCogIds: string[] = []

  if (payload.bookmarks) {
    payload.bookmarks = payload.bookmarks.map((bookmark) => {
      const bytes = bookmark.thumb ? dataUrlToBytes(bookmark.thumb) : null
      if (!bytes) return bookmark
      entries[bookmarkThumbEntryName(bookmark.id)] = bytes
      return { ...bookmark, thumb: bookmarkThumbEntryName(bookmark.id) }
    })
  }

  entries[PROJECT_JSON_ENTRY] = strToU8(JSON.stringify(payload, null, 2))

  if (!selection.localCogs) {
    return { bytes: zipSync(entries, { level: 0 }), isZip: true, bundledCogIds, missingCogIds }
  }

  for (const id of collectLocalCogIds(payload.sources)) {
    const file = getRegisteredLocalFile(id) ?? (await readPersistedCogFile(id))
    if (!file) {
      missingCogIds.push(id)
      console.warn(`[project-export] no bytes available for local COG source "${id}" — never persisted, evicted, or OPFS unsupported; only its settings will travel.`)
      continue
    }
    entries[localCogEntryName(id)] = new Uint8Array(await file.arrayBuffer())
    bundledCogIds.push(id)
  }

  return { bytes: zipSync(entries, { level: 0 }), isZip: true, bundledCogIds, missingCogIds }
}

/** Reverse of buildProjectExportArchive. `isZip` picks the parse path — a
 *  plain (non-zip) export is still accepted for backward compatibility with
 *  files exported before this bundling existed, or a fresh export with
 *  `localCogs` left unchecked. `bookmarkThumbBytesById` is only ever
 *  non-empty for a `localCogs` export, whose bookmarks reference
 *  `bookmarks_thumbs/<id>.jpg` instead of inlining base64 — see
 *  applyProjectImport, which resolves that reference back into a real data
 *  URL using this map before writing bookmarks to localStorage. */
export function parseProjectExportArchive(
  bytes: Uint8Array,
  isZip: boolean,
): { payload: ProjectExportPayload; cogBytesById: Map<string, Uint8Array>; bookmarkThumbBytesById: Map<string, Uint8Array> } {
  if (!isZip) {
    return { payload: JSON.parse(strFromU8(bytes)), cogBytesById: new Map(), bookmarkThumbBytesById: new Map() }
  }
  const entries = unzipSync(bytes)
  const projectEntry = entries[PROJECT_JSON_ENTRY]
  if (!projectEntry) throw new Error("zip has no project.json entry")
  const payload = JSON.parse(strFromU8(projectEntry))
  const cogBytesById = new Map<string, Uint8Array>()
  const bookmarkThumbBytesById = new Map<string, Uint8Array>()
  const bookmarkThumbPrefix = `${BOOKMARK_THUMBS_DIR}/`
  const localCogPrefix = `${LOCAL_COGS_DIR}/`
  for (const [name, data] of Object.entries(entries)) {
    if (name === PROJECT_JSON_ENTRY) continue
    if (name.startsWith(bookmarkThumbPrefix) && name.endsWith(".jpg")) {
      bookmarkThumbBytesById.set(name.slice(bookmarkThumbPrefix.length, -".jpg".length), data)
      continue
    }
    if (name.startsWith(localCogPrefix) && name.endsWith(".cog.tiff")) {
      cogBytesById.set(name.slice(localCogPrefix.length, -".cog.tiff".length), data)
      continue
    }
    // Bare `<id>.cog.tiff` at the zip root — a pre-local-cogs/-subfolder
    // export (see LOCAL_COGS_DIR) — kept readable for backward compat.
    // Anything else beyond this point is purely a convenience extra, not
    // re-imported.
    if (!name.endsWith(".cog.tiff")) continue
    cogBytesById.set(name.replace(/\.cog\.tiff$/, ""), data)
  }
  return { payload, cogBytesById, bookmarkThumbBytesById }
}

/** Applies an imported payload on top of whatever's already here — sources/
 *  bookmarks/drawing-layers upsert by id, a drawing layer's features merge
 *  into that layer's existing OPFS-persisted features, and settings values
 *  overwrite outright (single scalars, no meaningful "merge").
 *
 *  Writes straight to localStorage/OPFS rather than through jotai's atoms
 *  (see this module's own header comment) — callers MUST reload the page
 *  afterwards for already-mounted components to pick the change up.
 *
 *  `cogBytesById` (from parseProjectExportArchive, empty for a plain-JSON
 *  import) is persisted into the SAME OPFS store local-file-store.ts's own
 *  hydrateAllPersistedCogs already reads from on app start — so once these
 *  sources are merged in above and the page reloads, the existing "local COG
 *  hydration" flow picks the bytes up exactly as if the file had been
 *  persisted on this machine originally, no separate wiring needed.
 *
 *  Returns which cog-local ids actually got persisted here vs which failed
 *  (e.g. this machine's own OPFS quota rejected a large DEM even though the
 *  zip carried its bytes fine — opfs-file-store.ts's persist() never throws,
 *  it just returns false) so the caller can tell the user which sources will
 *  still need "Re-select file…" despite the bytes having been bundled.
 *
 *  `bookmarkThumbBytesById` (from parseProjectExportArchive, empty for a
 *  plain-JSON import or a non-localCogs zip) resolves any bookmark whose
 *  `thumb` is a `bookmarks_thumbs/<id>.jpg` path reference (see
 *  BOOKMARK_THUMBS_DIR) back into a real data URL before it's written to
 *  localStorage — every other reader of Bookmark.thumb in the app (the
 *  sidebar list, the gallery modal) uses it directly as an `<img src>` and
 *  has no reason to know a zip-relative-path form ever existed. */
export async function applyProjectImport(
  payload: ProjectExportPayload,
  cogBytesById?: Map<string, Uint8Array>,
  bookmarkThumbBytesById?: Map<string, Uint8Array>,
): Promise<{ persistedCogIds: string[]; failedCogIds: string[] }> {
  if (payload.sources) {
    const existingTerrain = readLocalJSON<CustomTerrainSource[]>("customTerrainSources", [])
    const existingBasemap = readLocalJSON<CustomBasemapSource[]>("customBasemapSources", [])
    writeLocalJSON("customTerrainSources", mergeById(existingTerrain, payload.sources.customTerrainSources))
    writeLocalJSON("customBasemapSources", mergeById(existingBasemap, payload.sources.customBasemapSources))
  }

  if (payload.bookmarks) {
    const existing = readLocalJSON<Bookmark[]>("bookmarks", [])
    const resolvedImported = payload.bookmarks.map((bookmark) => {
      if (!bookmark.thumb || bookmark.thumb.startsWith("data:")) return bookmark
      // A non-"data:" thumb is a bookmarks_thumbs/<id>.jpg reference (only
      // ever produced by a localCogs export) — resolve it back to a real
      // data URL, or drop it if this archive somehow didn't carry the file.
      const bytes = bookmarkThumbBytesById?.get(bookmark.id)
      return { ...bookmark, thumb: bytes ? bytesToDataUrl(bytes, "image/jpeg") : null }
    })
    writeLocalJSON("bookmarks", mergeById(existing, resolvedImported))
  }

  if (payload.drawings) {
    const existingLayers = readLocalJSON<DrawLayer[]>("drawingLayers", [])
    writeLocalJSON("drawingLayers", mergeById(existingLayers, payload.drawings.layers))

    const featuresByLayer = new Map<string, GeoJSONFeature[]>()
    for (const feature of payload.drawings.features) {
      const layerId = feature.properties?.layerId
      if (!layerId) continue
      const bucket = featuresByLayer.get(layerId) ?? []
      bucket.push(feature)
      featuresByLayer.set(layerId, bucket)
    }
    await Promise.all(
      Array.from(featuresByLayer.entries()).map(async ([layerId, imported]) => {
        const existingFeatures = (await readPersistedVectorLayerFeatures<GeoJSONFeature>(layerId)) ?? []
        await persistVectorLayerFeatures(layerId, mergeFeaturesById(existingFeatures, imported))
      }),
    )
  }

  if (payload.settings) {
    for (const [key, value] of Object.entries(payload.settings)) {
      if (!RETIRED_SETTINGS_KEYS.has(key)) writeLocalJSON(key, value)
    }
  }

  const persistedCogIds: string[] = []
  const failedCogIds: string[] = []
  if (cogBytesById && cogBytesById.size) {
    // `as BlobPart` — TS's DOM lib type for Blob's constructor wants a
    // Uint8Array<ArrayBuffer> specifically, but these bytes come back as the
    // wider Uint8Array<ArrayBufferLike> (from fflate's unzipSync); a plain
    // Uint8Array is accepted by Blob at runtime regardless, this is purely a
    // type-level mismatch (same one import-export-project-dialog.tsx hits
    // wrapping zipSync's output).
    await Promise.all(
      Array.from(cogBytesById.entries()).map(async ([id, bytes]) => {
        const ok = await persistCogFile(id, new Blob([bytes as BlobPart], { type: "image/tiff" }))
        if (ok) {
          persistedCogIds.push(id)
        } else {
          failedCogIds.push(id)
          // Diagnostic (2026-07-28): a non-secure origin (plain http:// on a
          // LAN IP, as opposed to `localhost` — which browsers treat as a
          // secure context even over http — or a real https:// deployment)
          // gets a MUCH smaller storage quota in most browsers, and
          // `navigator.storage.persist()` (called opportunistically right
          // after a successful write, see opfs-file-store.ts) typically
          // outright refuses to grant persistence at all outside a secure
          // context. Logging isSecureContext + the real quota estimate here
          // turns "likely quota" into a confirmed diagnosis instead of a guess.
          const estimate = await estimateStorage()
          console.warn(
            `[project-export] failed to persist local COG "${id}" on import — its settings were still imported, but you'll need to re-select the file. `
            + `Diagnostic: isSecureContext=${typeof window !== "undefined" ? window.isSecureContext : "?"}, origin=${typeof location !== "undefined" ? location.origin : "?"}, `
            + `storage usage=${formatBytes(estimate.usageBytes)}, quota=${estimate.quotaBytes != null ? formatBytes(estimate.quotaBytes) : "unknown"}. `
            + `A non-https, non-localhost origin (e.g. a plain LAN IP like http://192.168.x.x) commonly gets a far smaller quota and is denied persistent storage — serving over https (or accessing via localhost) usually fixes this.`,
          )
        }
      }),
    )
  }
  return { persistedCogIds, failedCogIds }
}

// Zip files start with a "PK" local-file-header signature — cheap way to
// tell a .zip archive (project.json + optional .cog.tiff blobs) apart from
// a plain-JSON export without trusting the file's extension.
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b
}

// Types only one of the two lists takes; "cog", "cog-local" and "tilejson"
// exist in both, so an entry of those types needs an explicit `kind`.
const TERRAIN_ONLY_TYPES = new Set(["terrainrgb", "terrarium", "vrt", "stac", "mosaicjson", "wms-raw", "dem-diff", "lerc", "quantized-mesh"])
const BASEMAP_ONLY_TYPES = new Set(["tms", "wms", "wmts", "image", "image-local", "iiif"])

/** A plain sources file, not a project export. Two shapes are read:
 *  `{ customTerrainSources?, customBasemapSources? }` (the `sources` block
 *  of a project export, and the keys of Settings > Save Project Preset's
 *  snippet), or one array of entries, each with `kind: "terrain" | "basemap"`
 *  (or no kind when its type belongs to one list only, so the array a
 *  section's Batch Edit shows is read as is unless it holds COGs or
 *  TileJSON). An entry needs a string `url` and `type`; `id` and `name`
 *  default. Null when nothing usable is there. */
export function parseSourcesFile(data: unknown): { sources: NonNullable<ProjectExportPayload["sources"]>; skipped: number } | null {
  const terrain: CustomTerrainSource[] = []
  const basemap: CustomBasemapSource[] = []
  let skipped = 0
  const stamp = Date.now().toString(36)
  let generated = 0
  const take = (entry: unknown, forced?: "terrain" | "basemap") => {
    const e = entry as Record<string, unknown> | null
    if (!e || typeof e !== "object" || typeof e.url !== "string" || typeof e.type !== "string") { skipped++; return }
    const { kind: rawKind, ...rest } = e
    const kind = forced
      ?? (rawKind === "terrain" || rawKind === "basemap" ? rawKind : undefined)
      ?? (TERRAIN_ONLY_TYPES.has(e.type) ? "terrain" : BASEMAP_ONLY_TYPES.has(e.type) ? "basemap" : undefined)
    if (!kind) { skipped++; return }
    const id = typeof e.id === "string" && e.id ? e.id : `imported-${stamp}-${generated++}`
    const source = { ...rest, id, name: typeof e.name === "string" && e.name ? e.name : id }
    if (kind === "terrain") terrain.push(source as unknown as CustomTerrainSource)
    else basemap.push(source as unknown as CustomBasemapSource)
  }
  if (Array.isArray(data)) {
    data.forEach((entry) => take(entry))
  } else if (data && typeof data === "object") {
    const o = data as Record<string, unknown>
    if (!Array.isArray(o.customTerrainSources) && !Array.isArray(o.customBasemapSources)) return null
    if (Array.isArray(o.customTerrainSources)) o.customTerrainSources.forEach((entry) => take(entry, "terrain"))
    if (Array.isArray(o.customBasemapSources)) o.customBasemapSources.forEach((entry) => take(entry, "basemap"))
  } else {
    return null
  }
  if (!terrain.length && !basemap.length) return null
  return { sources: { customTerrainSources: terrain, customBasemapSources: basemap }, skipped }
}

export type ProjectImportResult =
  | {
    ok: true
    kind: "project" | "sources"
    /** A caveat or a count for the user ("2 terrain sources added", local
     *  files to re-select), without the "reloading" part. */
    note?: string
    /** The project's view state, a raw query string to apply before the
     *  reload (see ProjectExportPayload.viewState). */
    viewState?: string
  }
  | { ok: false; error: string }

/** The Import button's whole path, for any caller holding the file's bytes
 *  (the General Settings dialog, the desktop app's command line through
 *  lib/desktop-bridge.ts): a project export (.json or .zip) or a plain
 *  sources file (parseSourcesFile). Writes storage; the caller applies
 *  `viewState` and reloads the page. */
export async function importProjectBytes(name: string, bytes: Uint8Array): Promise<ProjectImportResult> {
  const isZip = looksLikeZip(bytes)
  let parsed: ReturnType<typeof parseProjectExportArchive>
  try {
    parsed = parseProjectExportArchive(bytes, isZip)
  } catch {
    return { ok: false, error: `"${name}" isn't a valid project export.` }
  }
  const { payload, cogBytesById, bookmarkThumbBytesById } = parsed
  if (!payload || typeof payload !== "object" || !("version" in payload)) {
    const plain = isZip ? null : parseSourcesFile(payload)
    if (!plain) return { ok: false, error: `"${name}" doesn't look like a project export or a sources list.` }
    await applyProjectImport({ version: PROJECT_EXPORT_VERSION, exportedAt: Date.now(), sources: plain.sources })
    const t = plain.sources.customTerrainSources.length, b = plain.sources.customBasemapSources.length
    const parts = [t && `${t} terrain source${t === 1 ? "" : "s"}`, b && `${b} basemap source${b === 1 ? "" : "s"}`].filter(Boolean).join(" and ")
    const skipped = plain.skipped ? `, ${plain.skipped} entr${plain.skipped === 1 ? "y" : "ies"} skipped (no url or type, or a cog/tilejson without a kind)` : ""
    return { ok: true, kind: "sources", note: `${parts} added${skipped}` }
  }
  const { failedCogIds } = await applyProjectImport(payload, cogBytesById, bookmarkThumbBytesById)
  // Nothing bundled at all (plain export, or localCogs was left unchecked
  // at export time) — the generic warning applies. The more specific one
  // covers bytes that WERE bundled but failed to persist on THIS machine
  // (e.g. OPFS quota).
  const nothingBundled = hasLocalFileSources(payload.sources) && cogBytesById.size === 0
  const note = failedCogIds.length
    ? `${failedCogIds.length} local file${failedCogIds.length === 1 ? "" : "s"} failed to persist here — likely too large for this browser's storage; you'll need to re-select ${failedCogIds.length === 1 ? "it" : "them"}`
    : nothingBundled
      ? "some sources reference local files you'll need to re-select"
      : undefined
  return { ok: true, kind: "project", note, viewState: payload.viewState }
}
