// Library entry ids that were renamed or removed (lib/library-id-aliases.json):
// an old link, bookmark or saved view that names one gets the replacement
// instead of a silently-empty pane. Applied where every address enters the
// app, lib/url-keys.ts's migrateLegacyUrlKeys (the address bar at start,
// bookmarks, saved views, cloud storage), so nothing downstream sees an old
// id. The tile service (tile-server/build.mjs) and the QGIS plugin
// (qgis-plugin/make_app_defaults.py) read the same file.
import data from "./library-id-aliases.json"

export interface LibraryIdAlias {
  /** The id used instead. */
  to: string
  since?: string
  /** Shown once when the replacement is other data (a fallback). */
  notice?: string
}

export const LIBRARY_ID_ALIASES: Readonly<Record<string, LibraryIdAlias>> = data.aliases

/** The current id for a library id: itself when it was never renamed. A
 *  chain (a -> b -> c) is followed; a loop stops where it closes. */
export function resolveLibraryId(id: string): string {
  let cur = id
  const seen = new Set<string>()
  while (Object.hasOwn(LIBRARY_ID_ALIASES, cur) && !seen.has(cur)) {
    seen.add(cur)
    cur = LIBRARY_ID_ALIASES[cur].to
  }
  return cur
}

/** The parameters that carry library ids. A list one (comma-separated) is
 *  rewritten item by item; a single one only as a whole (terrainUrl and
 *  basemapUrl may be addresses with commas). */
const SINGLE_ID_PARAM = /^((terrain)?[sS]ource[A-H]|basemapSource[A-H]?|terrainUrl|basemapUrl)$/
const LIST_ID_PARAM = /^(overlayBasemapIds[B-H]?|addSources|coverageOverlays)$/

export interface AliasRewrite { param: string; from: string; to: string; notice?: string }

// The notices of the fallbacks met, each shown once: queued until the app
// sets its handler (TerrainViewer.tsx, a toast), then handed over as met.
const pendingNotices: AliasRewrite[] = []
const noticed = new Set<string>()
let noticeHandler: ((r: AliasRewrite) => void) | null = null

/** Sets what shows a fallback's notice, and hands it the ones met so far. */
export function setAliasNoticeHandler(handler: ((r: AliasRewrite) => void) | null): void {
  noticeHandler = handler
  if (handler) for (const r of pendingNotices.splice(0)) handler(r)
}

/** Replaces the old library ids a query string names, in place. Returns
 *  what changed (empty when nothing did). */
export function rewriteAliasedLibraryIds(params: URLSearchParams): AliasRewrite[] {
  const out: AliasRewrite[] = []
  const map = (param: string, id: string) => {
    const to = resolveLibraryId(id)
    if (to === id) return id
    const notice = LIBRARY_ID_ALIASES[id]?.notice
    out.push({ param, from: id, to, ...(notice ? { notice } : {}) })
    return to
  }
  for (const [param, value] of [...params.entries()]) {
    if (SINGLE_ID_PARAM.test(param)) {
      const next = map(param, value)
      if (next !== value) params.set(param, next)
    } else if (LIST_ID_PARAM.test(param)) {
      const next = value.split(",").map((item) => {
        const id = item.trim()
        return id ? map(param, id) : item
      }).join(",")
      if (next !== value) params.set(param, next)
    }
  }
  for (const r of out) {
    if (!r.notice || noticed.has(r.from)) continue
    noticed.add(r.from)
    if (noticeHandler) noticeHandler(r)
    else pendingNotices.push(r)
  }
  return out
}
