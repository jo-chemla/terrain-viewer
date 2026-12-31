// react-scan's own docs ask for this to be imported before react/react-dom so
// it can hook into React's internals as early as possible. A dynamic import
// (rather than a static one) keeps it out of the production bundle entirely:
// import.meta.env.DEV is statically replaced at build time, so Rollup treats
// this whole block as dead code and drops both it and the react-scan chunk.
if (import.meta.env.DEV) {
  // enabled: false keeps outline-drawing off by default; showToolbar must be
  // passed explicitly (not just left at its own default) — scan() early-
  // returns and skips creating the toolbar entirely if enabled is false and
  // showToolbar isn't ALSO explicitly true in this same options object.
  // Click the toolbar's play button to turn scanning back on.
  //
  // The toolbar's notifications log is stopped as soon as react-scan starts
  // it. It runs whatever `enabled` says and keeps, for each of the last 200
  // slow frames or interactions, the props and state of every component that
  // rendered: 4 to 7 MB of heap per cycle of layout and mode switches, which
  // read as a leak of the app (2026-12-31, docs/content/docs/dev/performance.mdx).
  // react-scan 0.5.7 has no option for it; its one handle is the cleanup it
  // stores on window each time it (re)starts the log, so that cleanup is run
  // on the spot. localStorage.reactScanNotifications = "1" keeps the log.
  let keepNotifications = false
  try { keepNotifications = localStorage.getItem("reactScanNotifications") === "1" } catch { /* storage refused */ }
  if (!keepNotifications) {
    Object.defineProperty(window, "reactScanCleanupListeners", {
      configurable: true,
      get: () => undefined,
      set: (stop: unknown) => { try { if (typeof stop === "function") stop() } catch { /* the log stays: only memory */ } },
    })
  }
  import("react-scan").then(({ scan }) => scan({ enabled: false, showToolbar: true }))
}

import React from "react"
import ReactDOM from "react-dom/client"
import { NuqsAdapter } from "nuqs/adapters/react"
import App from "./App"
import "./index.css"
import { initDesktopBridge } from "@/lib/desktop-bridge"

initDesktopBridge()
// Imported AFTER index.css so the [data-theme="…"] preset blocks (tweakcn color
// presets, picked from Settings > Appearance) win over :root/.dark by source order.
import "./styles/themes/index.css"
import { ThemeProvider } from "@/components/theme-provider"
import { TanStackDevtools } from '@tanstack/react-devtools'
import { startEmbedBridge } from "@/lib/embed-bridge"
import { migrateLegacyUrlKeys } from "@/lib/url-keys"
import { setWorkerUrl, setWorkerCount, getWorkerCount, getVersion } from "maplibre-gl"
import maplibrePkg from "maplibre-gl/package.json"
import { pushToast } from "@/components/ui/toast"
import type { SavedViewProblem } from "@/lib/unknown-source-ids"
// MapLibre 6 is ESM-only and, under a bundler, cannot find its own worker
// from import.meta.url; Vite's ?worker&url emits a self-contained chunk.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"

setWorkerUrl(maplibreWorkerUrl)

// MapLibre keeps ONE worker on Chrome, Edge and Firefox (up to 3 on Safari),
// shared by every map on the page. Contours are traced there (lib/contour-
// worker-client.ts), next to vector tile parsing, so a split view or a
// screenful of contour tiles queued on that single worker. The pool is sized
// like the raster one (lib/raster-compute-pool.ts): cores minus 2, at most 4.
// It must be set before the first map exists. localStorage "tv-map-workers"
// (1 to 8) overrides it, for measuring.
{
  let override = NaN
  try { override = Number(localStorage.getItem("tv-map-workers")) } catch { /* storage blocked */ }
  const cores = navigator.hardwareConcurrency || 4
  const wanted = override >= 1 && override <= 8 ? Math.round(override) : Math.max(1, Math.min(4, cores - 2))
  setWorkerCount(override >= 1 ? wanted : Math.max(getWorkerCount(), wanted))
}

// Dev only: the main thread's MapLibre comes from Vite's dependency cache,
// the worker from the installed package. After a bump the cache once kept
// 6.11.2 under the 6.13.0 worker: every tile failed with "can't deserialize
// unregistered class StructArrayLayout...", the style never loaded and the
// drawing tools never initialised, with nothing naming the cause. Compare
// the two versions and catch that error, and say what to do.
if (import.meta.env.DEV) {
  const installed = maplibrePkg.version
  const running = getVersion()
  const explain = (what: string) => {
    const title = "MapLibre is split across two versions"
    const body = `${what} Stop the dev server, delete node_modules/.vite and start it again (pnpm app --force).`
    console.error(`[dev] ${title}: ${body}`)
    pushToast({ key: "maplibre-version-split", title, body, duration: 120_000, tone: "alert", action: { label: "Reload", onClick: () => window.location.reload() } })
  }
  if (installed !== running) explain(`Vite's dependency cache serves ${running} to the page while ${installed} is installed (and runs the worker).`)
  window.addEventListener("unhandledrejection", (e) => {
    const msg = String((e.reason as { message?: string })?.message ?? e.reason ?? "")
    if (msg.includes("unregistered class")) explain("The worker sends tile data the page cannot read (" + msg.slice(0, 80) + ").")
  })
}

// Links written before the terrain-source URL keys were renamed carry
// sourceA=..; rewrite them before nuqs reads the address bar.
{
  const url = new URL(window.location.href)
  if (migrateLegacyUrlKeys(url.searchParams)) window.history.replaceState(window.history.state, "", url.toString())
}

// Two arrivals are settled before the app (and nuqs) reads the address bar,
// both rare, so their code is fetched only then (lib/view-sharing.ts):
//  - ?view=at/<did>/<rkey>: a saved view, one public record in its author's
//    AT Protocol repository. Read without an account, then the address
//    becomes the full link the record stands for, and the app starts as on
//    any link. The short form does not stay in the address bar: nuqs owns
//    the query string and writes the whole state back on the first change.
//  - #state=…&iss=…&code=…: the way back from an AT Protocol sign-in.
//  - ?view=dropbox/… or ?view=gdrive/…: a view file its owner shared from
//    their Dropbox or Google Drive (lib/cloud-storage/view-file.ts), read
//    the same way, one public download.
//  - ?code=…&state=dbx.…: the way back from a Dropbox sign-in.
//    In the sign-in popup, the result goes to the app tab and the popup
//    closes: the app does not start there (returns false).
// A ?view= that cannot be opened: one warning in the words of the other
// unknown ids of a link (lib/unknown-source-ids.ts, fetched only then: it
// reads the source lists), the loader's own sentence under it, and the
// pointer gone from the address (the callers below). `cause` is the
// loader's error, or the problem itself. Only a server that did not answer
// is worth a second try.
async function warnSavedView(raw: string, cause: unknown, detail: string): Promise<void> {
  const { savedViewMessage, savedViewProblemOf } = await import("@/lib/unknown-source-ids")
  const problem: SavedViewProblem = cause === "malformed" ? "malformed" : savedViewProblemOf(cause)
  pushToast({
    key: "saved-view", tone: "warn", title: savedViewMessage(raw, problem), body: `${detail} The app opened on its default view.`, duration: problem === "network" ? 30000 : 20000,
    ...(problem === "network" ? { action: { label: "Try again", onClick: () => { window.location.search = `?view=${encodeURIComponent(raw)}` } } } : {}),
  })
}

async function settleArrival(): Promise<boolean> {
  if (/[?&]state=dbx\./.test(window.location.search)) {
    const dbx = await import("@/lib/cloud-storage/dropbox")
    if (dbx.isDropboxCallback()) {
      const done = await dbx.completeDropboxSignIn()
      if (done.user) {
        pushToast({ key: "dropbox-sign-in", title: `Signed in to Dropbox as ${done.user.name}`, body: "Share → Saved views → Dropbox saves the current view to your Dropbox.", duration: 8000 })
        try { sessionStorage.setItem("tv-atproto-reopen-share", "1"); localStorage.setItem("tv-cloud-provider", "dropbox") } catch { /* storage blocked */ }
      } else pushToast({ key: "dropbox-sign-in", tone: "alert", title: "Dropbox sign-in did not complete", body: done.error, duration: 15000 })
    }
  }
  const hasView = /[?&]view=/.test(window.location.search)
  const isCallback = window.location.hash.includes("state=") && /[#&](code|error)=/.test(window.location.hash)
  if (!hasView && !isCallback) return true
  const vs = await import("@/lib/view-sharing")
  if (isCallback && vs.isSignInCallback()) {
    const done = await vs.completeSignIn()
    if (done.popup) {
      // A window opened by script may close itself; if the browser refuses
      // (the authorization page's isolation can drop that right), say so.
      const root = document.getElementById("root")!
      root.style.cssText = "font:14px system-ui,sans-serif;display:grid;place-items:center;height:100vh;padding:16px;text-align:center"
      root.textContent = done.session ? `Signed in as ${done.session.handle ? `@${done.session.handle}` : done.session.did}. You can close this window.` : done.error ? `Sign-in did not complete: ${done.error}` : "Sign-in cancelled. You can close this window."
      if (!done.error) setTimeout(() => window.close(), 300)
      return false
    }
    if (done.session) pushToast({ key: "atproto-sign-in", title: `Signed in as ${done.session.handle ?? done.session.did}`, body: "Share → Save view writes the current view to your account and gives a short link.", duration: 8000 })
    else pushToast({ key: "atproto-sign-in", tone: "alert", title: "Sign-in did not complete", body: done.error, duration: 15000 })
  }
  const url = new URL(window.location.href)
  const raw = url.searchParams.get(vs.VIEW_PARAM)
  if (raw === null) return true
  const ref = vs.parseViewRef(raw)
  // Whatever happens, the pointer leaves the address: a link copied later
  // must not carry it beside a state it no longer describes.
  url.searchParams.delete(vs.VIEW_PARAM)
  if (!ref && /^(dropbox|gdrive)\//.test(raw)) {
    const vf = await import("@/lib/cloud-storage/view-file")
    const cref = vf.parseCloudViewRef(raw)
    if (cref) {
      const label = vf.providerLabel(cref)
      try {
        const record = await vf.loadSharedCloudView(cref, { driveApiKey: vf.driveApiKey(import.meta.env) })
        window.history.replaceState(window.history.state, "", vs.expandedViewUrl(window.location.href, record, migrateLegacyUrlKeys))
        pushToast({ key: "saved-view", title: `Saved view: ${record.title}`, body: `Loaded from ${label}, where its owner shared it.`, duration: 6000 })
      } catch (e) {
        window.history.replaceState(window.history.state, "", url.toString())
        const known = e instanceof vf.ViewFileError
        await warnSavedView(raw, e, known ? (e as Error).message : "The file could not be read.")
        if (!known) console.error("[saved view]", e)
      }
      return true
    }
  }
  if (!ref) {
    window.history.replaceState(window.history.state, "", url.toString())
    await warnSavedView(raw, "malformed", "A saved view is at/<account>/<id>, or a shared Dropbox or Google Drive file.")
    return true
  }
  try {
    const view = await vs.loadView(ref)
    window.history.replaceState(window.history.state, "", vs.expandedViewUrl(window.location.href, view.record, migrateLegacyUrlKeys))
    pushToast({ key: "saved-view", title: `Saved view: ${view.record.title}`, body: `Loaded from ${new URL(view.pds).host}, the server of the account that saved it.`, duration: 6000 })
  } catch (e) {
    window.history.replaceState(window.history.state, "", url.toString())
    const known = e instanceof vs.ViewLoadError
    await warnSavedView(raw, e, known ? (e as Error).message : "The record could not be read.")
    if (!known) console.error("[saved view]", e)
  }
  return true
}

function start(): void {
// When iframed by an allowed meta-app wrapper (heritagewatch/anchise/localhost),
// stream our URL state up to it once a second — see lib/embed-bridge.ts.
startEmbedBridge()

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <React.Suspense>
      <NuqsAdapter
        // processUrlSearchParams={(search) => {
        //   search.sort()
        //   console.log({ search })
        //   return search
        // }}
        processUrlSearchParams={(search) => {
          const priorityOrder = [
            "project",
            "appMode",
            "viewMode", "zoom", "lat", "lng", "pitch", "bearing",
            "terrainSourceA", "splitStyle", "gridLayout", "terrainSourceB",
            "showHillshade", "showColorRelief", "showRasterBasemap", "showContours", "showBackground",
          ];

          const entries = Array.from(search.entries());
          const ordered = new URLSearchParams();

          // Insert priority keys in order, only if present
          for (const key of priorityOrder) {
            const found = entries.filter(([k]) => k === key);
            for (const [k, v] of found) ordered.append(k, v);
          }

          // Insert all remaining keys, preserving original order
          for (const [k, v] of entries) {
            if (!priorityOrder.includes(k)) {
              ordered.append(k, v);
            }
          }

          return ordered;
        }}
      >
        <ThemeProvider>
          <App />
        </ThemeProvider>
        <TanStackDevtools />
      </NuqsAdapter>
    </React.Suspense>
  </React.StrictMode>,
)
}

settleArrival().catch((e) => { console.error("[arrival]", e); return true }).then((go) => { if (go) start() })
