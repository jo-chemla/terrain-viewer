// The Share dialog's saved-views box (beta, Settings → Beta): one tab per
// place a view can be saved to, after kepler.gl's cloud providers. The
// AT Protocol tab is the existing panel (SavedViewPanel.tsx: handle sign-in,
// another account's views, posting to Bluesky); Dropbox and Google Drive
// go through the common provider shape (lib/cloud-storage/provider.ts):
// sign in, save, list with pictures, open, copy a link, delete. A provider
// whose public id is not in the build says "not configured". Loaded on
// demand (React.lazy in ShareSection.tsx), with the providers' code.
import type React from "react"
import { lazy, Suspense, useCallback, useEffect, useState } from "react"
import { Bookmark, Check, ExternalLink, FolderOpen, Link, Loader2, LogIn, LogOut, RefreshCw, Trash2 } from "lucide-react"
import { SiBluesky, SiDropbox, SiGoogledrive } from "react-icons/si"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { pushToast } from "@/components/ui/toast"
import { track } from "@/lib/analytics"
import { maskedParamKeys } from "@/lib/atproto-view"
import { CLOUD_PROVIDERS, preloadGoogleIdentity, viewOpenUrl, type CloudProvider, type CloudProviderName, type CloudUser, type SavedViewItem } from "@/lib/cloud-storage"
import { toViewThumbnail } from "@/lib/view-thumbnail"
import { isShareSavedViewsOpenAtom } from "@/lib/settings-atoms"
import { CollapsibleSection } from "./collapsible-section"

const SavedViewPanel = lazy(() => import("./SavedViewPanel"))

/** The last tab picked, and the one a Dropbox sign-in comes back to. */
const TAB_KEY = "tv-cloud-provider"

const ICONS: Record<CloudProviderName, React.FC<{ className?: string }>> = { atproto: SiBluesky, dropbox: SiDropbox, gdrive: SiGoogledrive }
const SHORT: Record<CloudProviderName, string> = { atproto: "Bluesky", dropbox: "Dropbox", gdrive: "Drive" }
const MODE_LABELS: Record<string, string> = { terrain: "Terrain", historical: "Historical imagery", rem: "River REM", georef: "Georeferencer" }

const button = "flex items-center justify-center gap-2 rounded-md px-3 py-2 border border-border bg-background hover:bg-muted/40 text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
const iconButton = "flex items-center justify-center h-6 w-6 rounded text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"

function formatDate(iso?: string): string {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
}

const message = (err: unknown, fallback: string) => (err as Error)?.message || fallback

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    pushToast({ key: "clipboard", tone: "alert", title: "Could not copy to the clipboard", body: text, duration: 20000 })
    return false
  }
}

/** One list item: its picture, fetched with the user's token when the list
 *  had none (Dropbox, Drive), as kepler.gl's lazy thumbnails. */
const Thumb: React.FC<{ provider: CloudProvider; item: SavedViewItem }> = ({ provider, item }) => {
  const [url, setUrl] = useState(item.thumbnailUrl)
  useEffect(() => {
    if (url || !item.hasThumbnail || !provider.getThumbnail) return
    let live = true
    provider.getThumbnail(item).then((u) => { if (live) setUrl(u) }, () => { /* no picture */ })
    return () => { live = false }
  }, [provider, item, url])
  return url
    ? <img src={url} alt="" loading="lazy" className="h-8 w-12 rounded-sm object-cover bg-muted shrink-0" />
    : <span className="h-8 w-12 rounded-sm bg-muted shrink-0" aria-hidden />
}

/** A provider's tab: Dropbox, Google Drive (and any provider of the shape). */
const ProviderPanel: React.FC<{ provider: CloudProvider; pageUrl: string; getSnapshot: () => Promise<Blob | null> }> = ({ provider, pageUrl, getSnapshot }) => {
  const unavailable = provider.unavailableReason()
  const [user, setUser] = useState<CloudUser | null>(() => provider.getUser())
  const [title, setTitle] = useState("")
  const [withPicture, setWithPicture] = useState(true)
  const [busy, setBusy] = useState<null | "sign-in" | "picture" | "save">(null)
  const [error, setError] = useState<string | null>(null)
  const [savedNote, setSavedNote] = useState<string | null>(null)
  const [items, setItems] = useState<SavedViewItem[] | null>(null)
  const [listBusy, setListBusy] = useState(false)
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<{ id: string; what: "delete" | "share" } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  // Google's script before the click, so the click opens its popup itself.
  useEffect(() => { if (!unavailable && provider.name === "gdrive") preloadGoogleIdentity().catch(() => { /* said on the click */ }) }, [provider.name, unavailable])

  const refresh = useCallback(async () => {
    setError(null)
    setListBusy(true)
    try {
      setItems(await provider.listViews())
    } catch (err) {
      setError(message(err, "The list could not be read"))
      setUser(provider.getUser())
    } finally {
      setListBusy(false)
    }
  }, [provider])

  const userId = user?.id ?? null
  const signedIn = !!user
  useEffect(() => { if (signedIn) void refresh() }, [signedIn, userId, refresh])

  const signIn = useCallback(async () => {
    setError(null)
    setBusy("sign-in")
    try {
      track("actions-share", { kind: `${provider.name}-sign-in` })
      setUser(await provider.login()) // Dropbox leaves the page
    } catch (err) {
      setError(message(err, "Sign-in failed"))
    } finally {
      setBusy(null)
    }
  }, [provider])

  const signOut = useCallback(async () => {
    setUser(null)
    setItems(null)
    setSavedNote(null)
    await provider.logout()
  }, [provider])

  const save = useCallback(async () => {
    setError(null)
    setSavedNote(null)
    try {
      let thumbnail: Blob | null = null
      if (withPicture) {
        setBusy("picture")
        try {
          const snapshot = await getSnapshot()
          if (snapshot) thumbnail = await toViewThumbnail(snapshot)
        } catch (err) {
          console.warn("[saved view] no picture:", err)
        }
      }
      setBusy("save")
      const out = await provider.uploadView({ title, pageHref: pageUrl, thumbnail })
      track("actions-share", { kind: `${provider.name}-save` })
      setSavedNote(`Saved "${out.item.title}" to ${provider.displayName}.${out.thumbnailError ? ` Without its picture: ${out.thumbnailError}` : ""}`)
      void refresh()
    } catch (err) {
      setError(message(err, "The view could not be saved"))
      setUser(provider.getUser())
    } finally {
      setBusy(null)
    }
  }, [getSnapshot, pageUrl, provider, refresh, title, withPicture])

  const open = useCallback(async (item: SavedViewItem) => {
    setError(null)
    setRowBusy(item.id)
    try {
      const record = await provider.downloadView(item)
      track("actions-share", { kind: `${provider.name}-open` })
      window.location.assign(viewOpenUrl(record, window.location.href))
    } catch (err) {
      setError(message(err, "The view could not be opened"))
      setRowBusy(null)
    }
  }, [provider])

  const share = useCallback(async (item: SavedViewItem) => {
    setError(null)
    setConfirming(null)
    setRowBusy(item.id)
    try {
      const link = await provider.getShareUrl(item)
      track("actions-share", { kind: `${provider.name}-link` })
      setItems((list) => list?.map((x) => (x.id === item.id ? { ...x, link } : x)) ?? list)
      if (await copyText(link)) { setCopied(item.id); setTimeout(() => setCopied((c) => (c === item.id ? null : c)), 2000) }
    } catch (err) {
      setError(message(err, "No link could be made"))
    } finally {
      setRowBusy(null)
    }
  }, [provider])

  const remove = useCallback(async (item: SavedViewItem) => {
    setError(null)
    setRowBusy(item.id)
    try {
      await provider.deleteView(item)
      track("actions-share", { kind: `${provider.name}-delete` })
      setItems((list) => list?.filter((x) => x.id !== item.id) ?? list)
    } catch (err) {
      setError(message(err, "The view could not be deleted"))
    } finally {
      setRowBusy(null)
      setConfirming(null)
    }
  }, [provider])

  const search = (() => { try { return new URL(pageUrl).search } catch { return "" } })()
  const masked = maskedParamKeys(search)
  const manage = provider.getManagementUrl()

  if (unavailable) {
    return (
      <div className="space-y-1 min-w-0">
        <p className="text-[11px] font-medium">Not configured</p>
        <p className="text-[10px] text-muted-foreground break-words">{unavailable}</p>
        <p className="text-[10px] text-muted-foreground break-words">
          Whoever deploys the app registers it with {provider.displayName} once: see <a href="/docs/features/cloud-storage" target="_blank" rel="noreferrer" className="underline">Cloud storage</a> in the docs.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2 min-w-0">
      <p className="text-[10px] text-muted-foreground break-words">{provider.storageMessage}</p>
      {!user ? (
        <button onClick={signIn} disabled={busy !== null} className={`${button} w-full`}>
          {busy === "sign-in" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogIn className="h-3.5 w-3.5" />}
          Sign in to {provider.displayName}
        </button>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-[11px] text-muted-foreground truncate" title={user.email ?? user.name}>Signed in as <span className="text-foreground font-medium">{user.name}</span></span>
            <button onClick={signOut} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer shrink-0">
              <LogOut className="h-3 w-3" />Sign out
            </button>
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" aria-label="Title of the saved view" maxLength={300} className="h-8 text-xs flex-1 min-w-0" />
            <button onClick={save} disabled={busy !== null} className={`${button} shrink-0`}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bookmark className="h-3.5 w-3.5" />}
              {busy === "picture" ? "Capturing…" : busy === "save" ? "Saving…" : "Save view"}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${provider.name}-picture`} className="text-[11px] text-muted-foreground cursor-pointer">Include a picture of the map</Label>
            <Switch id={`${provider.name}-picture`} checked={withPicture} onCheckedChange={setWithPicture} className="cursor-pointer" />
          </div>
          {masked.length > 0 && (
            <p className="text-[10px] text-amber-700 dark:text-amber-400 break-words">
              A key inside a source address ({masked.join(", ")}) is replaced by a placeholder in the file: that source will not load from a shared link.
            </p>
          )}
          {savedNote && <p className="text-[10px] text-green-700 dark:text-green-400 break-words">{savedNote}</p>}

          <div className="space-y-1 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="text-[11px] text-muted-foreground truncate">Your saved views</span>
              <span className="flex items-center gap-0.5 shrink-0">
                {manage && <a href={manage} target="_blank" rel="noreferrer" className={iconButton} title={`Open the folder in ${provider.displayName}`} aria-label={`Open the folder in ${provider.displayName}`}><FolderOpen className="h-3.5 w-3.5" /></a>}
                <button onClick={refresh} disabled={listBusy} className={iconButton} title="Read the list again" aria-label="Read the list again">
                  {listBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                </button>
              </span>
            </div>
            {items && items.length === 0 && <p className="text-[10px] text-muted-foreground">No saved view yet.</p>}
            {items && items.length > 0 && (
              <ul className="space-y-1 max-h-56 overflow-y-auto min-w-0" aria-label={`Saved views in ${provider.displayName}`}>
                {items.map((item) => {
                  const mode = item.appMode ? MODE_LABELS[item.appMode] : undefined
                  const isBusy = rowBusy === item.id
                  return (
                    <li key={item.id} className="flex items-center gap-2 min-w-0 rounded-md border border-border/60 bg-background/60 px-1.5 py-1">
                      <Thumb provider={provider} item={item} />
                      <span className="flex-1 min-w-0">
                        <span className="block text-[11px] font-medium truncate" title={item.title}>{item.title}</span>
                        <span className="block text-[10px] text-muted-foreground truncate">{[formatDate(item.createdAt), mode, item.link ? "shared" : undefined].filter(Boolean).join(" · ")}</span>
                      </span>
                      {confirming?.id === item.id ? (
                        <span className="flex items-center gap-1 shrink-0 text-[10px]">
                          <span className="text-muted-foreground">{confirming.what === "delete" ? "Delete?" : "Make public?"}</span>
                          <button
                            onClick={() => (confirming.what === "delete" ? remove(item) : share(item))} disabled={isBusy}
                            className={`rounded px-1.5 py-0.5 border cursor-pointer disabled:opacity-50 ${confirming.what === "delete" ? "border-destructive/50 text-destructive hover:bg-destructive/10" : "border-border hover:bg-muted/60"}`}
                            title={confirming.what === "share" ? "Anyone who has the link can read this view's file (not the rest of your storage)" : undefined}
                          >
                            {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : confirming.what === "delete" ? "Delete" : "Share"}
                          </button>
                          <button onClick={() => setConfirming(null)} disabled={isBusy} className="rounded px-1.5 py-0.5 border border-border hover:bg-muted/60 cursor-pointer">Keep</button>
                        </span>
                      ) : (
                        <span className="flex items-center gap-0.5 shrink-0">
                          <button onClick={() => open(item)} disabled={isBusy} className={iconButton} title="Open this view" aria-label={`Open ${item.title}`}>
                            {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
                          </button>
                          {provider.hasSharingUrl() && (
                            <button
                              onClick={() => (item.link || !provider.shareMakesPublic ? share(item) : setConfirming({ id: item.id, what: "share" }))} disabled={isBusy}
                              className={iconButton} title={item.link ? "Copy its link" : "Copy a link anyone opens (shares this file publicly)"} aria-label={`Copy the link of ${item.title}`}
                            >
                              {copied === item.id ? <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400" /> : <Link className="h-3.5 w-3.5" />}
                            </button>
                          )}
                          <button onClick={() => setConfirming({ id: item.id, what: "delete" })} disabled={isBusy} className={iconButton} title="Delete this view" aria-label={`Delete ${item.title}`}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </>
      )}
      {error && <p className="text-[10px] text-destructive break-words">{error}</p>}
    </div>
  )
}

const CloudViewsPanel: React.FC<{
  /** The address of the view (the Share dialog's, sources by URL). */
  pageUrl: string
  /** The dialog's snapshot of the map, or null when there is none. */
  getSnapshot: () => Promise<Blob | null>
}> = ({ pageUrl, getSnapshot }) => {
  const [tab, setTab] = useState<CloudProviderName>(() => {
    try {
      const t = localStorage.getItem(TAB_KEY)
      return CLOUD_PROVIDERS.some((p) => p.name === t) ? (t as CloudProviderName) : "atproto"
    } catch { return "atproto" }
  })
  const pick = (name: CloudProviderName) => {
    setTab(name)
    try { localStorage.setItem(TAB_KEY, name) } catch { /* storage blocked */ }
  }
  const provider = CLOUD_PROVIDERS.find((p) => p.name === tab) ?? CLOUD_PROVIDERS[0]

  return (
    <div className="rounded-md border border-border bg-muted/20 px-3 py-2 min-w-0">
      <CollapsibleSection
        title="Save view"
        openAtom={isShareSavedViewsOpenAtom}
        icon={<Bookmark className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
        titleClassName="text-xs font-medium"
        headerExtra={<span className="text-[10px] text-muted-foreground shrink-0">beta</span>}
        contentClassName="space-y-2 pt-2 min-w-0"
      >
      <div role="tablist" aria-label="Where to save the view" className="grid grid-cols-3 gap-1 rounded-md bg-muted/50 p-0.5 min-w-0">
        {CLOUD_PROVIDERS.map((p) => {
          const Icon = ICONS[p.name]
          const off = !!p.unavailableReason() && p.name !== "atproto"
          return (
            <button
              key={p.name} role="tab" aria-selected={tab === p.name} onClick={() => pick(p.name)}
              title={off ? `${p.displayName}: not configured in this copy of the app` : p.displayName}
              className={`flex items-center justify-center gap-1.5 min-w-0 rounded px-2 py-1 text-[11px] font-medium cursor-pointer transition-colors duration-150 ${tab === p.name ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"} ${off ? "opacity-60" : ""}`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{SHORT[p.name]}</span>
            </button>
          )
        })}
      </div>
      <div role="tabpanel" className="min-w-0">
        {provider.name === "atproto" ? (
          <Suspense fallback={<Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}>
            <SavedViewPanel pageUrl={pageUrl} getSnapshot={getSnapshot} embedded />
          </Suspense>
        ) : (
          <ProviderPanel key={provider.name} provider={provider} pageUrl={pageUrl} getSnapshot={getSnapshot} />
        )}
      </div>
      </CollapsibleSection>
    </div>
  )
}

export default CloudViewsPanel
