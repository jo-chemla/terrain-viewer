import type { MapRef } from "react-map-gl/maplibre"
import type React from "react"
import { useState, useCallback, useRef, useMemo, useEffect, lazy, Suspense } from "react"
import { Share2, Check, ImageIcon, Loader2, Link, Scissors, AlertCircle, PanelRight, Code, Globe, Info, Layers } from "lucide-react"
import { track } from "@/lib/analytics"
import { useAtom, useAtomValue } from "jotai"
import { customTerrainSourcesAtom, customBasemapSourcesAtom, tileServerUrlAtom, atprotoBetaEnabledAtom, isSharePlatformsOpenAtom, isShareEmbedOpenAtom } from "@/lib/settings-atoms"
import { CollapsibleSection } from "./collapsible-section"
import { makePortableShareUrl, type PortableResult } from "@/lib/portable-share-url"
import { modeShareUrl } from "@/lib/mode-share-url"
import { blueskyIntentUrl } from "@/lib/bluesky-intent"
// Same import-cycle shape as product-tour.tsx's — established/working here.
import { sectionOpenAtom, DEFAULT_OPEN_STATE } from "./TerrainControlPanel"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import {
  SiX,
  SiBluesky,
  SiMastodon,
  SiThreads,
  SiReddit,
} from "react-icons/si"
import { FaLinkedin } from "react-icons/fa6";
import { TooltipButton } from "./controls-components"
import { captureMapScreenshot, copyBlobToClipboard } from "@/lib/controls-utils"
import { pushToast } from "@/components/ui/toast"

// The "Save view" box (beta): its code, and the storage clients behind
// it (AT Protocol, Dropbox, Google Drive), load when the box is first shown.
const CloudViewsPanel = lazy(() => import("./CloudViewsPanel"))
// Written by lib/view-sharing.ts when a sign-in completes, before the app
// starts: the dialog opens itself again on the way back.
const REOPEN_SHARE_KEY = "tv-atproto-reopen-share"

// ── config — swap these for your self-hosted Zipline or Dub.co instance ──────

const IMGBB_API_KEY = import.meta.env.VITE_IMGBB_API_KEY ?? ""
// Expiry in seconds. 600 = 10 min — plenty for all social crawlers.
const IMGBB_EXPIRY_SECONDS = 600

// Set ONE of these depending on your shortener:
const DUB_API_KEY = import.meta.env.VITE_DUB_API_KEY ?? ""
// OR for self-hosted Zipline:
// const ZIPLINE_BASE_URL = import.meta.env.VITE_ZIPLINE_BASE_URL ?? ""
// const ZIPLINE_TOKEN   = import.meta.env.VITE_ZIPLINE_TOKEN   ?? ""

// ── types ────────────────────────────────────────────────────────────────────

interface SharePlatform {
  id: string
  name: string
  icon: React.FC<{ className?: string }>
  color: string
  buildUrl: (text: string, pageUrl: string, title: string) => string
  hint?: string
}

type ShortenState =
  | { status: "idle" }
  | { status: "loading"; step: "screenshot" | "upload" | "shorten" }
  | { status: "done"; shortUrl: string }
  | { status: "error"; message: string }

// ── shared text / title ───────────────────────────────────────────────────────

const SHARE_TEXT =
  "Just used Terrain-Viewer from @iconem — an interactive terrain editor with hillshade, contours, color-relief hypso, normals & more built on top of Maplibre by @jo_chemla 🗺️\n\n"

const SHARE_TITLE = "Terrain-Viewer — interactive hillshade & terrain editor"

// ── platform definitions ──────────────────────────────────────────────────────

const PLATFORMS: SharePlatform[] = [
  {
    id: "twitter",
    name: "X / Twitter",
    icon: SiX,
    color: "#000000",
    buildUrl: (text, pageUrl) =>
      `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(pageUrl)}`,
  },
  {
    id: "bluesky",
    name: "Bluesky",
    icon: SiBluesky,
    color: "#0085ff",
    // The text is cut so the link always fits in a post's 300 graphemes.
    buildUrl: (text, pageUrl) => blueskyIntentUrl(text, pageUrl, { separator: "\n\n" }),
  },
  {
    id: "mastodon",
    name: "Mastodon",
    icon: SiMastodon,
    color: "#6364ff",
    buildUrl: (text, pageUrl) =>
      `https://sharetomastodon.github.io/?title=${encodeURIComponent(text)}&url=${encodeURIComponent(pageUrl)}`,
    hint: "picks your instance",
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    icon: FaLinkedin,
    color: "#0a66c2",
    buildUrl: (_text, pageUrl) =>
      `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(pageUrl)}`,
  },
  {
    id: "threads",
    name: "Threads",
    icon: SiThreads,
    color: "#000000",
    buildUrl: (text, pageUrl) =>
      `https://www.threads.net/intent/post?text=${encodeURIComponent(`${text} ${pageUrl}`)}`,
  },
  {
    id: "reddit",
    name: "Reddit",
    icon: SiReddit,
    color: "#ff4500",
    buildUrl: (text, pageUrl) =>
      `https://reddit.com/submit?type=IMAGE&title=${encodeURIComponent(text)}&url=${encodeURIComponent(pageUrl)}`,
  },
]

// ── helpers ───────────────────────────────────────────────────────────────────

/** Upload a Blob to imgbb, return the public image URL. */
async function uploadToImgbb(blob: Blob): Promise<string> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      // Strip the data:image/...;base64, prefix
      resolve(result.split(",")[1])
    }
    reader.onerror = () => reject(new Error("FileReader failed"))
    reader.readAsDataURL(blob)
  })

  const form = new FormData()
  form.append("image", base64)
  form.append("expiration", String(IMGBB_EXPIRY_SECONDS))

  const res = await fetch(`https://api.imgbb.com/1/upload?key=${IMGBB_API_KEY}`, {
    method: "POST",
    body: form,
  })
  const data = await res.json()
  if (!data.success) throw new Error(`imgbb upload failed: ${data?.error?.message ?? "unknown"}`)
  return data.data.url as string
}

/** Shorten a URL via Dub.co, optionally attaching an OG image URL. */
async function shortenWithDub(destinationUrl: string, imageUrl?: string): Promise<string> {
  const body: Record<string, string> = { url: destinationUrl }
  if (imageUrl) {
    body.image = imageUrl
    body.title = SHARE_TITLE
    body.description = SHARE_TEXT.trim()
  }

  const res = await fetch("https://api.dub.co/links", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${DUB_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`Dub.co error: ${data?.error?.message ?? res.statusText}`)
  return data.shortLink as string
}

// ── CopyUrlButton ─────────────────────────────────────────────────────────────

const CopyUrlButton: React.FC<{ pageUrl: string }> = ({ pageUrl }) => {
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(pageUrl)
      track("actions-share", { kind: "copy-url" })
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      pushToast({
        key: "clipboard",
        tone: "alert", title: "Could not copy to the clipboard",
        body: "The browser refused the write — this usually means the page is not focused, or clipboard permission is blocked. Select the text and copy it by hand.",
      })
    }
  }, [pageUrl])

  return (
    <button
      onClick={handleCopy}
      className="
        flex items-center justify-center gap-2 w-full rounded-md px-3 py-2
        border border-border bg-background hover:bg-muted/40
        text-xs font-medium transition-colors duration-150 cursor-pointer
      "
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" />
          <span className="text-green-600 dark:text-green-400">URL copied!</span>
        </>
      ) : (
        <>
          <Link className="h-3.5 w-3.5 shrink-0" />
          Copy URL to clipboard
        </>
      )}
    </button>
  )
}

// ── IframeSnippet ────────────────────────────────────────────────────────
// The current view as an <iframe>. The side panel has to be open to reach
// this dialog, so the embed usually wants it closed: the sidebarCollapsed
// state field is overridden in the snippet's URL.

const IframeSnippet: React.FC<{ pageUrl: string }> = ({ pageUrl }) => {
  const [hideSidebar, setHideSidebar] = useState(true)
  const [copied, setCopied] = useState(false)
  const snippet = useMemo(() => {
    const url = new URL(pageUrl)
    url.searchParams.delete("sidebarCollapsed")
    if (hideSidebar) url.searchParams.set("sidebarCollapsed", "true")
    return `<iframe src="${url.toString()}" width="100%" height="600" style="border: 0" allow="fullscreen; clipboard-write" loading="lazy"></iframe>`
  }, [pageUrl, hideSidebar])
  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(snippet)
      track("actions-share", { kind: "copy-iframe" })
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      pushToast({
        key: "clipboard",
        tone: "alert", title: "Could not copy to the clipboard",
        body: "The browser refused the write — this usually means the page is not focused, or clipboard permission is blocked. Select the text and copy it by hand.",
      })
    }
  }, [snippet])
  return (
    <div className="space-y-2 min-w-0">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <Label htmlFor="share-iframe-hide-sidebar" className="text-xs text-muted-foreground cursor-pointer min-w-0">Hide the side panel</Label>
        <Switch id="share-iframe-hide-sidebar" checked={hideSidebar} onCheckedChange={setHideSidebar} className="cursor-pointer shrink-0" />
      </div>
      <pre className="rounded-md bg-muted/40 border border-border px-3 py-2 text-[11px] leading-relaxed whitespace-pre-wrap break-all max-h-24 overflow-y-auto"><code>{snippet}</code></pre>
      <button
        onClick={handleCopy}
        className="flex items-center justify-center gap-2 w-full rounded-md px-3 py-2 border border-border bg-background hover:bg-muted/40 text-xs font-medium transition-colors duration-150 cursor-pointer"
      >
        {copied ? <><Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" /><span className="text-green-600 dark:text-green-400">Iframe copied!</span></> : <><Code className="h-3.5 w-3.5 shrink-0" />Copy iframe code</>}
      </button>
    </div>
  )
}

// ── CopyUrlWithPanelsButton ───────────────────────────────────────────────────
// Same URL as CopyUrlButton, plus one-shot ?openSections=/&closeSections=
// params (see TerrainViewer.tsx's embed-config effect) reproducing the
// CURRENT sidebar fold state on the recipient's side. Only keys that differ
// from DEFAULT_OPEN_STATE are encoded, keeping the link short — the fold
// state itself stays jotai atomWithStorage, never nuqs (URL-tracking every
// panel click would churn history), so this button is the shareable bridge.

const CopyUrlWithPanelsButton: React.FC<{ pageUrl: string }> = ({ pageUrl }) => {
  const [copied, setCopied] = useState(false)
  const [sectionOpen] = useAtom(sectionOpenAtom)

  const handleCopy = useCallback(async () => {
    try {
      const url = new URL(pageUrl)
      const open: string[] = []
      const close: string[] = []
      for (const [key, defaultOpen] of Object.entries(DEFAULT_OPEN_STATE)) {
        const current = (sectionOpen as Record<string, boolean>)[key] ?? defaultOpen
        if (current && !defaultOpen) open.push(key)
        else if (!current && defaultOpen) close.push(key)
      }
      url.searchParams.delete("openSections")
      url.searchParams.delete("closeSections")
      if (open.length) url.searchParams.set("openSections", open.join(","))
      if (close.length) url.searchParams.set("closeSections", close.join(","))
      await navigator.clipboard.writeText(url.toString())
      track("actions-share", { kind: "copy-url-panels" })
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      pushToast({
        key: "clipboard",
        tone: "alert", title: "Could not copy to the clipboard",
        body: "The browser refused the write — this usually means the page is not focused, or clipboard permission is blocked. Select the text and copy it by hand.",
      })
    }
  }, [pageUrl, sectionOpen])

  return (
    <button
      onClick={handleCopy}
      className="
        flex items-center justify-center gap-2 w-full rounded-md px-3 py-2
        border border-border bg-background hover:bg-muted/40
        text-xs font-medium transition-colors duration-150 cursor-pointer
      "
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" />
          <span className="text-green-600 dark:text-green-400">URL copied!</span>
        </>
      ) : (
        <>
          <PanelRight className="h-3.5 w-3.5 shrink-0" />
          Copy URL with panel state
        </>
      )}
    </button>
  )
}

// ── ShortenToggle ─────────────────────────────────────────────────────────────

const SHORTEN_STORAGE_KEY = "terrain-viewer:shorten-urls"
const PORTABLE_STORAGE_KEY = "terrain-viewer:share-sources-by-url"

// ── PortableSourcesToggle ─────────────────────────────────────────────────────
// Always shown; the switch is disabled when the link names none of the
// user's own sources (library entries resolve everywhere). Lists what
// travels by URL and what cannot (local files, entries needing more than a
// URL and a type).

const PortableSourcesToggle: React.FC<{
  enabled: boolean
  onChange: (v: boolean) => void
  result: PortableResult
}> = ({ enabled, onChange, result }) => {
  const nothingToRewrite = !result.replaced.length && !result.kept.length
  return (
    <div className="rounded-md border border-border bg-muted/20 px-3 py-2 space-y-1">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Globe className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <Label htmlFor="portable-sources-toggle" className="text-xs font-medium cursor-pointer select-none">
            Name my sources by URL
          </Label>
          <Tooltip>
            <TooltipTrigger render={<Info className="h-3 w-3 text-muted-foreground cursor-help" />} />
            <TooltipContent side="top" className="max-w-[260px] text-xs">
              Your own terrain, basemap and overlay sources are written into the link as their remote URL and type instead of an id from this browser, so the recipient's app loads them without having them in its library. Local files and entries that need more than a URL and a type stay by id.
            </TooltipContent>
          </Tooltip>
        </div>
        <Switch id="portable-sources-toggle" checked={enabled} onCheckedChange={onChange} disabled={nothingToRewrite} />
      </div>
      {nothingToRewrite && (
        <p className="text-[10px] text-muted-foreground">This link names none of your own sources: library entries resolve for everyone as they are.</p>
      )}
      {enabled && result.replaced.length > 0 && (
        <p className="text-[10px] text-muted-foreground">By URL: {result.replaced.join(", ")}</p>
      )}
      {result.kept.length > 0 && (
        <p className="text-[10px] text-muted-foreground">Stay by id (the recipient needs them in their own list): {result.kept.map((k) => `${k.name} (${k.reason})`).join(", ")}</p>
      )}
    </div>
  )
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- parked: its JSX in ShareModal is commented out, kept to re-enable
const ShortenToggle: React.FC<{
  enabled: boolean
  onChange: (v: boolean) => void
  state: ShortenState
}> = ({ enabled, onChange, state }) => {
  const stepLabel: Record<string, string> = {
    screenshot: "Capturing…",
    upload: "Uploading image…",
    shorten: "Shortening…",
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-2">
        <Scissors className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <Label
          htmlFor="shorten-toggle"
          className="text-xs font-medium cursor-pointer select-none"
        >
          Shorten URL + attach OG image
        </Label>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {state.status === "loading" && (
          <span className="text-[10px] text-muted-foreground flex items-center gap-1">
            <Loader2 className="h-3 w-3 animate-spin" />
            {stepLabel[state.step]}
          </span>
        )}
        {state.status === "error" && (
          <Tooltip>
            <TooltipTrigger render={<AlertCircle className="h-3.5 w-3.5 text-destructive cursor-help" />} />
            <TooltipContent side="top" className="max-w-[200px] text-xs">
              {state.message}
            </TooltipContent>
          </Tooltip>
        )}
        <Switch
          id="shorten-toggle"
          checked={enabled}
          onCheckedChange={onChange}
          disabled={state.status === "loading"}
        />
      </div>
    </div>
  )
}

// ── ShortUrlDisplay ───────────────────────────────────────────────────────────

// ── QgisProjectButton ─────────────────────────────────────────────────────────

/** The view as a QGIS project, from the tile service set in Settings: its
 *  /qgis.qgz with the share link's own query (the service reads the app's
 *  parameters as they are), every layer of the app loaded and grouped, the
 *  view's ones checked. Shown once the service's /health answers. */
const QgisProjectButton: React.FC<{ pageUrl: string; open: boolean }> = ({ pageUrl, open }) => {
  const tileServerUrl = useAtomValue(tileServerUrlAtom)
  const base = tileServerUrl.trim().replace(/\/+$/, "")
  const [status, setStatus] = useState<"idle" | "ok" | "down">("idle")
  useEffect(() => {
    if (!open || !base) { setStatus("idle"); return }
    let cancelled = false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    fetch(`${base}/health`, { signal: controller.signal })
      .then((r) => { if (!cancelled) setStatus(r.ok ? "ok" : "down") })
      .catch(() => { if (!cancelled) setStatus("down") })
      .finally(() => clearTimeout(timer))
    return () => { cancelled = true; clearTimeout(timer); controller.abort() }
  }, [open, base])
  if (!base || status === "idle") return null
  if (status === "down") {
    return <p className="text-[10px] text-muted-foreground px-1 break-words">The tile service at {base} does not answer: no QGIS project.</p>
  }
  let query = ""
  try { query = new URL(pageUrl).search } catch { /* not a URL */ }
  return (
    <a
      href={`${base}/qgis.qgz${query}`}
      download="terrain-viewer.qgz"
      onClick={() => track("actions-share", { kind: "qgis" })}
      className="
        flex items-center justify-center gap-2 w-full min-w-0 rounded-md px-3 py-2
        border border-border bg-background hover:bg-muted/40
        text-xs font-medium transition-colors duration-150 cursor-pointer no-underline
      "
    >
      <Layers className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Export QGIS project</span>
    </a>
  )
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- parked: its JSX in ShareModal is commented out, kept to re-enable
const ShortUrlDisplay: React.FC<{ shortUrl: string }> = ({ shortUrl }) => {
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shortUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      pushToast({
        key: "clipboard",
        tone: "alert", title: "Could not copy to the clipboard",
        body: "The browser refused the write — this usually means the page is not focused, or clipboard permission is blocked. Select the text and copy it by hand.",
      })
    }
  }, [shortUrl])

  return (
    <button
      onClick={handleCopy}
      className="
        flex items-center justify-between gap-2 w-full rounded-md px-3 py-2
        border border-green-500/40 bg-green-500/10 hover:bg-green-500/20
        text-xs font-medium transition-colors duration-150 cursor-pointer
      "
    >
      <span className="truncate text-green-600 dark:text-green-400 font-mono">{shortUrl}</span>
      {copied ? (
        <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" />
      ) : (
        <Link className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" />
      )}
    </button>
  )
}

// ── ShareModal ────────────────────────────────────────────────────────────────

const ShareModal: React.FC<{
  open: boolean
  onOpenChange: (v: boolean) => void
  mapRef?: React.RefObject<MapRef | null>
}> = ({ open, onOpenChange, mapRef }) => {
  const [imageCopied, setImageCopied] = useState(false)
  const [imageError, setImageError] = useState(false)
  const [isLoadingImage, setIsLoadingImage] = useState(false)

  // Shorten toggle — persisted to localStorage
  const [shortenEnabled, setShortenEnabled] = useState(() => {
    try {
      return localStorage.getItem(SHORTEN_STORAGE_KEY) === "true"
    } catch {
      return false
    }
  })

  const [shortenState, setShortenState] = useState<ShortenState>({ status: "idle" })

  // Cache the Blob so canvas is only encoded once per modal session
  const cachedBlobRef = useRef<Blob | null>(null)
  // Cache the short URL so we don't re-shorten on re-render
  const cachedShortUrlRef = useRef<string | null>(null)

  // "Sources by URL": the user's own remote sources named by their URL and
  // type instead of a localStorage id, so the link works for someone who
  // does not have them (lib/portable-share-url.ts). Persisted like the
  // shorten toggle.
  const [portableEnabled, setPortableEnabled] = useState(() => {
    try { return localStorage.getItem(PORTABLE_STORAGE_KEY) !== "false" } catch { return true }
  })
  const handlePortableToggle = useCallback((v: boolean) => {
    setPortableEnabled(v)
    try { localStorage.setItem(PORTABLE_STORAGE_KEY, String(v)) } catch {}
  }, [])
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const customBasemapSources = useAtomValue(customBasemapSourcesAtom)
  const rawPageUrl = typeof window !== "undefined" ? window.location.href : ""
  const portable = useMemo(
    () => (rawPageUrl ? makePortableShareUrl(rawPageUrl, customTerrainSources, customBasemapSources) : { url: rawPageUrl, replaced: [], kept: [] }),
    // Recomputed each time the dialog opens: the URL is read from the window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawPageUrl, customTerrainSources, customBasemapSources, open],
  )
  // The page's state as an address, and the link handed out: the same on
  // the path of the app mode in use (/rem/?…, /historical/?…), whose page
  // has that mode's link preview (lib/mode-share-url.ts). Copy, the short
  // link, the social intents and the embed snippet all take the second;
  // the QGIS project reads the state's query and takes the first.
  const stateUrl = portableEnabled ? portable.url : rawPageUrl
  const pageUrl = useMemo(() => modeShareUrl(stateUrl), [stateUrl])
  const atprotoBeta = useAtomValue(atprotoBetaEnabledAtom)

  const platformUrls = useMemo(() => {
    // If we have a short URL, use it for intent links; otherwise fall back to pageUrl
    const urlToShare =
      shortenEnabled && shortenState.status === "done" ? shortenState.shortUrl : pageUrl
    return Object.fromEntries(
      PLATFORMS.map((p) => [p.id, p.buildUrl(SHARE_TEXT, urlToShare, SHARE_TITLE)])
    )
  }, [pageUrl, shortenEnabled, shortenState])

  // ── shorten toggle handler ──────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- parked with ShortenToggle (commented-out JSX below)
  const handleShortenToggle = useCallback(
    (enabled: boolean) => {
      setShortenEnabled(enabled)
      try {
        localStorage.setItem(SHORTEN_STORAGE_KEY, String(enabled))
      } catch {}

      // Reset shorten state when toggled off
      if (!enabled) {
        setShortenState({ status: "idle" })
        cachedShortUrlRef.current = null
        return
      }

      // If already done (cached), no need to re-run
      if (cachedShortUrlRef.current) {
        setShortenState({ status: "done", shortUrl: cachedShortUrlRef.current })
        return
      }

      // Kick off the full pipeline
      runShortenPipeline()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapRef, pageUrl]
  )

  // Run automatically when the modal opens if shorten was already enabled
  useEffect(() => {
    if (open && shortenEnabled && shortenState.status === "idle" && !cachedShortUrlRef.current) {
      runShortenPipeline()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const getOrCreateBlob = useCallback(async (): Promise<Blob | null> => {
    if (cachedBlobRef.current) return cachedBlobRef.current
    if (!mapRef?.current) return null
    const blob = await captureMapScreenshot(mapRef, "png")
    if (blob) cachedBlobRef.current = blob
    return blob
  }, [mapRef])

  const runShortenPipeline = useCallback(async () => {
    setShortenState({ status: "loading", step: "screenshot" })
    try {
      // 1. Capture screenshot
      const blob = await getOrCreateBlob()

      let imageUrl: string | undefined
      if (blob && IMGBB_API_KEY) {
        // 2. Upload to imgbb
        setShortenState({ status: "loading", step: "upload" })
        imageUrl = await uploadToImgbb(blob)
      }

      // 3. Shorten with Dub.co (attaching OG image if we have one)
      setShortenState({ status: "loading", step: "shorten" })
      const shortUrl = await shortenWithDub(pageUrl, imageUrl)

      cachedShortUrlRef.current = shortUrl
      setShortenState({ status: "done", shortUrl })
    } catch (err) {
      setShortenState({ status: "error", message: err instanceof Error ? err.message : "Unknown error" })
    }
  }, [getOrCreateBlob, pageUrl])

  // ── native share ────────────────────────────────────────────────────────────

  const [canNativeShare, setCanNativeShare] = useState(false)
  useEffect(() => {
    setCanNativeShare(!!navigator?.share)
  }, [])

  const handleNativeShare = useCallback(async () => {
    track("actions-share", { kind: "native" })
    const urlToShare =
      shortenEnabled && shortenState.status === "done" ? shortenState.shortUrl : pageUrl
    try {
      const blob = await getOrCreateBlob()
      if (
        blob &&
        navigator.canShare?.({
          files: [new File([blob], "terrain-view.png", { type: blob.type })],
        })
      ) {
        await navigator.share({
          title: SHARE_TITLE,
          text: SHARE_TEXT,
          url: urlToShare,
          files: [new File([blob], "terrain-view.png", { type: blob.type })],
        })
      } else {
        await navigator.share({ title: SHARE_TITLE, text: SHARE_TEXT, url: urlToShare })
      }
    } catch {
      // user cancelled
    }
  }, [getOrCreateBlob, pageUrl, shortenEnabled, shortenState])

  // ── copy image ──────────────────────────────────────────────────────────────

  const copyImage = useCallback(async (): Promise<boolean> => {
    setIsLoadingImage(true)
    try {
      const blob = await getOrCreateBlob()
      if (!blob) { setImageError(true); return false }
      await copyBlobToClipboard(blob)
      setImageCopied(true)
      setImageError(false)
      return true
    } catch (error) {
      console.error("Failed to copy image:", error)
      setImageError(true)
      return false
    } finally {
      setIsLoadingImage(false)
    }
  }, [getOrCreateBlob])

  const handlePlatformMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return
      copyImage().catch(() => {})
    },
    [copyImage]
  )

  // ── modal close ─────────────────────────────────────────────────────────────

  const handleOpenChange = useCallback(
    (v: boolean) => {
      if (!v) {
        cachedBlobRef.current = null
        cachedShortUrlRef.current = null
        setImageCopied(false)
        setImageError(false)
        setIsLoadingImage(false)
        setShortenState({ status: "idle" })
      }
      onOpenChange(v)
    },
    [onOpenChange]
  )

  // ── active URL for copy button ──────────────────────────────────────────────

  const activeUrl =
    shortenEnabled && shortenState.status === "done" ? shortenState.shortUrl : pageUrl

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border [&>button]:cursor-pointer">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Share2 className="h-4 w-4" />
            Share this view
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Shares the current URL with all your map settings. Click a platform to open its
            composer. Your screenshot is copied to clipboard automatically — press{" "}
            <kbd className="px-1 py-0.5 rounded bg-muted text-[10px] font-mono border border-border">
              Ctrl+V
            </kbd>
            {" / "}
            <kbd className="px-1 py-0.5 rounded bg-muted text-[10px] font-mono border border-border">
              ⌘V
            </kbd>{" "}
            to paste before publishing.
          </DialogDescription>
        </DialogHeader>

        {/* The link and its copy buttons: always shown, above the folds. */}
        <div className="flex flex-col gap-1 min-w-0">
          <CopyUrlButton pageUrl={activeUrl} />
          {/* Copy image */}
          <button
            onClick={copyImage}
            disabled={isLoadingImage}
            className="
              flex items-center justify-center gap-2 w-full rounded-md px-3 py-2
              border border-border bg-background hover:bg-muted/40
              text-xs font-medium transition-colors duration-150 cursor-pointer
              disabled:opacity-50 disabled:cursor-not-allowed
            "
          >
            {isLoadingImage ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>Capturing screenshot…</span>
              </>
            ) : imageCopied ? (
              <>
                <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" />
                <span className="text-green-600 dark:text-green-400">Screenshot copied — paste with Ctrl+V / ⌘V</span>
              </>
            ) : imageError ? (
              <>
                <ImageIcon className="h-3.5 w-3.5 text-destructive shrink-0" />
                <span className="text-destructive">Clipboard access denied</span>
              </>
            ) : (
              <>
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                Copy screenshot to clipboard
              </>
            )}
          </button>

          <CopyUrlWithPanelsButton pageUrl={activeUrl} />
        </div>

        <PortableSourcesToggle enabled={portableEnabled} onChange={handlePortableToggle} result={portable} />

        {atprotoBeta && open && (
          <Suspense fallback={null}>
            <CloudViewsPanel pageUrl={stateUrl} getSnapshot={getOrCreateBlob} />
          </Suspense>
        )}

        {/* ── Shorten toggle (top of modal body) ── */}
        {/* <ShortenToggle
          enabled={shortenEnabled}
          onChange={handleShortenToggle}
          state={shortenState}
        /> */}

        {/* Short URL display when ready */}
        {/* {shortenEnabled && shortenState.status === "done" && (
          <ShortUrlDisplay shortUrl={shortenState.shortUrl} />
        )} */}

        {/* Error hint */}
        {/* {shortenEnabled && shortenState.status === "error" && (
          <p className="text-[10px] text-destructive px-1">
            ⚠ Could not shorten URL — using full URL instead. Check your API keys.
          </p>
        )} */}

        {/* ── Platform buttons, native share and the posted text (foldable) ── */}
        <CollapsibleSection
          card
          title="Share on a platform"
          openAtom={isSharePlatformsOpenAtom}
          icon={<Share2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
          titleClassName="text-xs font-medium"
          contentClassName="space-y-2 pt-2 min-w-0"
        >
          <div className="grid grid-cols-3 gap-1.5">
            {PLATFORMS.map((platform) => {
              const Icon = platform.icon
              return (
                // render={<a/>} merges the tooltip's hover/focus handlers onto
                // the anchor itself, so onMouseDown (fresh-URL capture) still
                // fires on the same element — no wrapper swallows it.
                <Tooltip key={platform.id}>
                  <TooltipTrigger
                    render={
                      <a
                        href={platformUrls[platform.id]}
                        target="_blank"
                        rel="noopener noreferrer"
                        onMouseDown={handlePlatformMouseDown}
                        onClick={() => track("actions-share", { kind: platform.id })}
                        className="
                          group flex flex-col items-center justify-center gap-1.5
                          rounded-md px-2 py-3
                          border border-border hover:border-border/60
                          bg-background hover:bg-muted/40
                          transition-all duration-150 cursor-pointer no-underline
                        "
                      >
                        <span className="flex h-8 w-8 items-center justify-center rounded-md transition-transform group-hover:scale-110">
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="text-[10px] text-muted-foreground group-hover:text-foreground transition-colors leading-tight text-center">
                          {platform.name}
                        </span>
                      </a>
                    }
                  />
                  <TooltipContent><p>{platform.hint ? `${platform.name} — ${platform.hint}` : platform.name}</p></TooltipContent>
                </Tooltip>
              )
            })}
          </div>

          {/* Native mobile share */}
          {canNativeShare && (
            <button
              onClick={handleNativeShare}
              className="
                flex items-center justify-center gap-2 w-full rounded-md px-3 py-2
                border border-border bg-background hover:bg-muted/40
                text-xs font-medium transition-colors duration-150 cursor-pointer
              "
            >
              <Share2 className="h-3.5 w-3.5 shrink-0" />
              Native Share (for apps like WhatsApp, Slack...)
            </button>
          )}

          {/* Text preview: what the platform buttons post */}
          <div className="rounded-md bg-muted/40 border border-border px-3 py-2 text-xs text-foreground/80 leading-relaxed break-words">
            {SHARE_TEXT}
          </div>
        </CollapsibleSection>

        <QgisProjectButton pageUrl={stateUrl} open={open} />

        <CollapsibleSection
          card
          title="Embed as an iframe"
          openAtom={isShareEmbedOpenAtom}
          icon={<Code className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
          titleClassName="text-xs font-medium"
          contentClassName="pt-2 min-w-0"
        >
          <IframeSnippet pageUrl={activeUrl} />
        </CollapsibleSection>
      </DialogContent>
    </Dialog>
  )
}

// ── ShareButton (drop-in for DownloadSection) ─────────────────────────────────

export const ShareButton: React.FC<{
  mapRef?: React.RefObject<MapRef | null>
}> = ({ mapRef }) => {
  const [open, setOpen] = useState(false)
  // Back from an AT Protocol or Dropbox sign-in started in this dialog: open it again.
  const atprotoBeta = useAtomValue(atprotoBetaEnabledAtom)
  useEffect(() => {
    try {
      if (sessionStorage.getItem(REOPEN_SHARE_KEY) !== "1") return
      sessionStorage.removeItem(REOPEN_SHARE_KEY)
      if (atprotoBeta) setOpen(true)
    } catch { /* storage blocked */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <TooltipButton
        icon={Share2}
        label="Share"
        tooltip="Share to social media"
        onClick={() => setOpen(true)}
        className="flex-1 bg-transparent"
      />
      <ShareModal open={open} onOpenChange={setOpen} mapRef={mapRef} />
    </>
  )
}