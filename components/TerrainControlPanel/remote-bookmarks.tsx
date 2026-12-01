// The remote half of the Bookmarks section: the views saved on the
// providers the user is signed in to (AT Protocol, Dropbox, Google Drive,
// lib/cloud-storage), as rows of the same shape as the local bookmarks
// (view-row.tsx) with the buttons the Share dialog's saved views have:
// open, copy a link, Bluesky, post with preview, delete. Also the gallery's
// Remote part and the "save to remote" menu of a local bookmark. Loaded on
// demand (React.lazy in bookmarks-section.tsx and bookmarks-gallery-modal.tsx),
// with the providers' code, so none of it is in the app's first load.
import type React from "react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Check, ExternalLink, FolderOpen, ImageOff, Link, Loader2, LogIn, LogOut, Plus, RefreshCw, Send, Trash2 } from "lucide-react"
import { SiBluesky, SiDropbox, SiGoogledrive } from "react-icons/si"
import { pushToast } from "@/components/ui/toast"
import { Tip } from "@/components/ui/tooltip"
import { track } from "@/lib/analytics"
import { blueskyIntentUrl } from "@/lib/bluesky-intent"
import { preloadGoogleIdentity, viewOpenUrl, type CloudProvider, type CloudProviderName, type SavedViewItem } from "@/lib/cloud-storage"
import {
  loadRemoteOnce, refreshRemote, removeRemoteItem, setRemoteUser, updateRemoteItem, useRemoteViews, type RemoteProviderState,
} from "@/lib/cloud-storage/remote-views-store"
import { toViewThumbnail } from "@/lib/view-thumbnail"
import { signIn as atprotoSignIn, signInUnavailableReason as atprotoUnavailable } from "@/lib/view-sharing"
import { cn } from "@/lib/utils"
import { PostEditor, type Draft } from "./SavedViewPanel"
import { ViewRow } from "./view-row"

export const PROVIDER_ICONS: Record<CloudProviderName, React.FC<{ className?: string }>> = { atproto: SiBluesky, dropbox: SiDropbox, gdrive: SiGoogledrive }
export const PROVIDER_SHORT: Record<CloudProviderName, string> = { atproto: "Bluesky", dropbox: "Dropbox", gdrive: "Drive" }
const MODE_LABELS: Record<string, string> = { terrain: "Terrain", historical: "Historical imagery", rem: "River REM", georef: "Georeferencer" }

const iconButton = "flex items-center justify-center h-8 w-8 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
const smallIconButton = "flex items-center justify-center h-6 w-6 rounded text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
const chip = "flex items-center justify-center gap-1.5 min-w-0 rounded-md px-2 py-1.5 border border-border bg-background hover:bg-muted/40 text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"

const message = (err: unknown, fallback: string) => (err as Error)?.message || fallback

function formatDate(iso?: string): string {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    pushToast({ key: "clipboard", tone: "alert", title: "Could not copy to the clipboard", body: text, duration: 20000 })
    return false
  }
}

const fail = (title: string, err: unknown) => pushToast({ key: "remote-bookmark", tone: "alert", title, body: message(err, "") || undefined })

// Pictures fetched with the user's token (Dropbox, Drive), kept for the
// session so the sidebar and the gallery fetch each one once.
const thumbCache = new Map<string, Promise<string | undefined>>()
function useRemoteThumb(provider: CloudProvider, item: SavedViewItem): string | undefined {
  const [url, setUrl] = useState(item.thumbnailUrl)
  useEffect(() => {
    if (item.thumbnailUrl) { setUrl(item.thumbnailUrl); return }
    if (!item.hasThumbnail || !provider.getThumbnail) return
    const key = `${provider.name}:${item.id}`
    let p = thumbCache.get(key)
    if (!p) { p = provider.getThumbnail(item).catch(() => undefined); thumbCache.set(key, p) }
    let live = true
    p.then((u) => { if (live) setUrl(u) })
    return () => { live = false }
  }, [provider, item])
  return url
}

/** Saves a view (a query string and its picture, as a data: or https
 *  address) to a provider; the remote list is read again after. */
export async function uploadToRemote(provider: CloudProvider, view: { title: string; search: string; thumb?: string | null }): Promise<void> {
  const search = view.search.replace(/^\?/, "")
  const pageHref = `${window.location.origin}${window.location.pathname}?${search}`
  let thumbnail: Blob | null = null
  if (view.thumb) {
    try { thumbnail = await toViewThumbnail(await (await fetch(view.thumb)).blob()) } catch (err) { console.warn("[remote bookmark] no picture:", err) }
  }
  const out = await provider.uploadView({ title: view.title, pageHref, thumbnail })
  track("actions-share", { kind: `${provider.name}-save` })
  pushToast({ key: "remote-bookmark", title: `Saved to ${provider.displayName}`, body: out.thumbnailError ? `"${out.item.title}", without its picture: ${out.thumbnailError}` : `"${out.item.title}"`, duration: 5000 })
  await refreshRemote(provider.name)
}

/** One saved view on a provider: the sidebar's row (ViewRow, the same as a
 *  local bookmark's) or the gallery's card, with the saved views' buttons. */
export const RemoteViewItem: React.FC<{
  state: RemoteProviderState
  item: SavedViewItem
  variant?: "row" | "card"
  /** Shows the provider's icon in the second line (the gallery's All). */
  showProvider?: boolean
  onPost?: (draft: Draft) => void
}> = ({ state, item, variant = "row", showProvider, onPost }) => {
  const { provider } = state
  const thumb = useRemoteThumb(provider, item)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<null | "delete" | "share">(null)
  const [copied, setCopied] = useState(false)
  const Icon = PROVIDER_ICONS[provider.name]
  const mode = item.appMode ? MODE_LABELS[item.appMode] : undefined
  const subtitle = (
    <span className="inline-flex items-center gap-1 min-w-0">
      {showProvider && <Icon className="h-3 w-3 shrink-0" />}
      <span className="truncate">{[formatDate(item.createdAt), mode, provider.name !== "atproto" && item.link ? "shared" : undefined].filter(Boolean).join(" · ")}</span>
    </span>
  )

  const open = useCallback(async (newTab = false) => {
    if (item.link && (newTab || provider.name === "atproto")) {
      track("actions-share", { kind: `${provider.name}-open` })
      if (newTab) window.open(item.link, "_blank", "noopener,noreferrer")
      else window.location.assign(item.link)
      return
    }
    setBusy(true)
    try {
      const record = await provider.downloadView(item)
      track("actions-share", { kind: `${provider.name}-open` })
      const href = viewOpenUrl(record, window.location.href)
      if (newTab) { window.open(href, "_blank", "noopener,noreferrer"); setBusy(false) } else window.location.assign(href)
    } catch (err) {
      fail("The view could not be opened", err)
      setBusy(false)
    }
  }, [item, provider])

  const share = useCallback(async () => {
    setConfirming(null)
    setBusy(true)
    try {
      const link = await provider.getShareUrl(item)
      track("actions-share", { kind: `${provider.name}-link` })
      updateRemoteItem(provider.name, item.id, { link })
      if (await copyText(link)) { setCopied(true); setTimeout(() => setCopied(false), 2000) }
    } catch (err) {
      fail("No link could be made", err)
    } finally {
      setBusy(false)
    }
  }, [item, provider])

  const remove = useCallback(async () => {
    setBusy(true)
    try {
      await provider.deleteView(item)
      track("actions-share", { kind: `${provider.name}-delete` })
      removeRemoteItem(provider.name, item.id)
    } catch (err) {
      fail("The view could not be deleted", err)
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }, [item, provider])

  const btn = variant === "card" ? smallIconButton : iconButton
  const ico = variant === "card" ? "h-3 w-3" : "h-3.5 w-3.5"
  const actions = confirming ? (
    <span className="flex items-center gap-1 shrink-0 text-[10px]">
      <span className="text-muted-foreground">{confirming === "delete" ? "Delete?" : "Make public?"}</span>
      <Tip content={confirming === "share" ? "Anyone who has the link can read this view's file (not the rest of your storage)" : undefined}><button
        onClick={() => (confirming === "delete" ? remove() : share())} disabled={busy}
        className={cn("rounded px-1.5 py-0.5 border cursor-pointer disabled:opacity-50", confirming === "delete" ? "border-destructive/50 text-destructive hover:bg-destructive/10" : "border-border hover:bg-muted/60")}
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : confirming === "delete" ? "Delete" : "Share publicly"}
      </button></Tip>
      {/* "Keep private" cancels: nothing is shared, no link copied. */}
      <button onClick={() => setConfirming(null)} disabled={busy} className="rounded px-1.5 py-0.5 border border-border hover:bg-muted/60 cursor-pointer">{confirming === "delete" ? "Keep" : "Keep private"}</button>
    </span>
  ) : (
    <span className="flex items-center shrink-0">
      <Tip content="Open this view"><button onClick={() => open()} disabled={busy} className={btn} aria-label={`Open ${item.title}`}>
        {busy ? <Loader2 className={cn(ico, "animate-spin")} /> : <ExternalLink className={ico} />}
      </button></Tip>
      {provider.hasSharingUrl() && (
        <Tip content={item.link ? "Copy its link" : "Copy a link anyone opens (shares this file publicly)"}><button
          onClick={() => (item.link || !provider.shareMakesPublic ? share() : setConfirming("share"))} disabled={busy}
          className={btn} aria-label={`Copy the link of ${item.title}`}
        >
          {copied ? <Check className={cn(ico, "text-green-600 dark:text-green-400")} /> : <Link className={ico} />}
        </button></Tip>
      )}
      {provider.name === "atproto" && item.link && (
        <Tip content="Open in Bluesky: a new post with the link, the site's generic card (no sign-in needed)"><a
          href={blueskyIntentUrl(item.title && item.title !== "Untitled view" ? item.title : "", item.link)} target="_blank" rel="noreferrer"
          className={btn} aria-label={`Share ${item.title} on Bluesky`} onClick={() => track("actions-share", { kind: "atproto-intent" })}
        >
          <SiBluesky className={ico} />
        </a></Tip>
      )}
      {provider.name === "atproto" && item.link && onPost && (
        <Tip content="Post with preview… (the view's own picture as the card; opens an editor, posts nothing by itself)"><button
          className={btn} aria-label={`Post ${item.title} to Bluesky with its preview`}
          onClick={() => onPost({ link: item.link!, title: item.title, thumbnail: item.thumbnailRef as Draft["thumbnail"], previewUrl: item.thumbnailUrl })}
        >
          <Send className={ico} />
        </button></Tip>
      )}
      <Tip content="Delete this view"><button onClick={() => setConfirming("delete")} disabled={busy} className={btn} aria-label={`Delete ${item.title}`}>
        <Trash2 className={ico} />
      </button></Tip>
    </span>
  )

  const openProps = {
    onClick: (e: React.MouseEvent) => void open(e.ctrlKey || e.metaKey || e.shiftKey),
    onAuxClick: (e: React.MouseEvent) => { if (e.button === 1) { e.preventDefault(); void open(true) } },
    onMouseDown: (e: React.MouseEvent) => { if (e.button === 1) e.preventDefault() },
    disabled: busy,
  }

  if (variant === "card") {
    return (
      <div className="group overflow-hidden rounded-lg border text-left transition-colors hover:border-foreground/40 min-w-0">
        <button type="button" className="relative block w-full cursor-pointer" {...openProps} aria-label={`Open ${item.title}`}>
          <div className="aspect-[16/10] w-full bg-muted">
            {thumb ? <img src={thumb} alt="" loading="lazy" className="h-full w-full object-cover" /> : (
              <div className="flex h-full w-full items-center justify-center text-muted-foreground"><ImageOff className="h-5 w-5" /></div>
            )}
          </div>
        </button>
        <div className="flex items-center gap-1 px-2 py-1.5 min-w-0">
          <button type="button" className="min-w-0 flex-1 text-left cursor-pointer" {...openProps} title={item.title}>
            <div className="truncate text-[10px] leading-tight text-muted-foreground">{subtitle}</div>
            <div className="truncate text-xs font-medium leading-tight">{item.title}</div>
          </button>
          {actions}
        </div>
      </div>
    )
  }
  return <ViewRow title={item.title} subtitle={subtitle} thumb={thumb} openProps={openProps} openTooltip="Open this view" actions={actions} />
}

/** Sign-in buttons for the providers nobody is signed in to. Bluesky's opens
 *  its popup on the click (no handle typed); another AT Protocol server is
 *  in the Share dialog's Save view box. */
export const RemoteSignInButtons: React.FC<{ states: RemoteProviderState[] }> = ({ states }) => {
  const [busy, setBusy] = useState<CloudProviderName | null>(null)
  const out = states.filter((s) => !s.user)
  const needsGoogle = out.some((s) => s.provider.name === "gdrive")
  // Google's script before the click, so the click opens its popup itself.
  useEffect(() => { if (needsGoogle) preloadGoogleIdentity().catch(() => { /* said on the click */ }) }, [needsGoogle])
  if (out.length === 0) return null
  const atprotoReason = atprotoUnavailable()

  const signIn = async (s: RemoteProviderState) => {
    const name = s.provider.name
    setBusy(name)
    try {
      track("actions-share", { kind: name === "atproto" ? "atproto-sign-in-bluesky" : `${name}-sign-in` })
      if (name === "atproto") {
        const res = await atprotoSignIn(null) // a popup, or this tab leaves when blocked
        if ("session" in res) setRemoteUser(name, s.provider.getUser())
      } else {
        const user = await s.provider.login() // Dropbox leaves the page
        setRemoteUser(name, user)
      }
    } catch (err) {
      fail("Sign-in failed", err)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid gap-1.5 min-w-0" style={{ gridTemplateColumns: `repeat(${out.length}, minmax(0, 1fr))` }}>
      {out.map((s) => {
        const Icon = PROVIDER_ICONS[s.provider.name]
        const disabled = busy !== null || (s.provider.name === "atproto" && !!atprotoReason)
        return (
          <Tip key={s.provider.name} content={s.provider.name === "atproto" && atprotoReason ? atprotoReason : `Sign in to ${s.provider.displayName}: ${s.provider.storageMessage}`}>
            <button type="button" onClick={() => void signIn(s)} disabled={disabled} className={chip}>
              {busy === s.provider.name ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <Icon className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate">{PROVIDER_SHORT[s.provider.name]}</span>
            </button>
          </Tip>
        )
      })}
    </div>
  )
}

/** One signed-in provider in the Remote group: who, its tools, its views. */
const ProviderGroup: React.FC<{
  state: RemoteProviderState
  getCurrentView: () => Promise<{ title: string; search: string; thumb: string | null }>
}> = ({ state, getCurrentView }) => {
  const { provider, user, items, loading, error } = state
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const Icon = PROVIDER_ICONS[provider.name]
  const manage = provider.getManagementUrl()

  const saveCurrent = async () => {
    setSaving(true)
    try {
      await uploadToRemote(provider, await getCurrentView())
    } catch (err) {
      fail(`Could not save to ${provider.displayName}`, err)
    } finally {
      setSaving(false)
    }
  }
  const signOut = async () => {
    setDraft(null)
    await provider.logout()
    setRemoteUser(provider.name, null)
  }

  return (
    <div className="space-y-1 min-w-0">
      <div className="flex items-center gap-1 min-w-0 pl-1">
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs font-medium shrink-0">{PROVIDER_SHORT[provider.name]}</span>
        <span className="flex-1 min-w-0 truncate text-[11px] text-muted-foreground" title={user?.email ?? user?.name}>{user?.name}</span>
        <Tip content={`Save the current view to ${provider.displayName}`}><button onClick={saveCurrent} disabled={saving} className={smallIconButton} aria-label={`Save the current view to ${provider.displayName}`}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
        </button></Tip>
        <Tip content="Read the list again"><button onClick={() => void refreshRemote(provider.name)} disabled={loading} className={smallIconButton} aria-label={`Read the ${provider.displayName} list again`}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button></Tip>
        {manage && <Tip content={`Open the folder in ${provider.displayName}`}><a href={manage} target="_blank" rel="noreferrer" className={smallIconButton} aria-label={`Open the folder in ${provider.displayName}`}><FolderOpen className="h-3.5 w-3.5" /></a></Tip>}
        <Tip content={`Sign out of ${provider.displayName}`}><button onClick={signOut} className={smallIconButton} aria-label={`Sign out of ${provider.displayName}`}><LogOut className="h-3.5 w-3.5" /></button></Tip>
      </div>
      {items && items.length === 0 && <p className="px-1 text-[11px] text-muted-foreground">No saved view yet: + saves the current view here.</p>}
      {items && items.length > 0 && (
        <div className="space-y-1 min-w-0" aria-label={`Saved views in ${provider.displayName}`}>
          {items.map((item) => <RemoteViewItem key={item.id} state={state} item={item} onPost={provider.name === "atproto" ? setDraft : undefined} />)}
        </div>
      )}
      {!items && loading && <p className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />Reading the list…</p>}
      {error && <p className="px-1 text-[11px] text-destructive break-words">{error}</p>}
      {provider.name === "atproto" && draft && <PostEditor key={draft.link} draft={draft} onClose={() => setDraft(null)} />}
    </div>
  )
}

/** The Bookmarks section's Remote group. */
const RemoteBookmarksGroup: React.FC<{
  getCurrentView: () => Promise<{ title: string; search: string; thumb: string | null }>
}> = ({ getCurrentView }) => {
  const states = useRemoteViews()
  useEffect(() => { loadRemoteOnce() }, [])
  const signedIn = states.filter((s) => s.user)
  return (
    <div className="space-y-2 min-w-0">
      {signedIn.length === 0 && (
        <p className="px-1 text-[11px] text-muted-foreground break-words">
          Views saved in your own Bluesky account{states.length > 1 ? `, ${states.filter((s) => s.provider.name !== "atproto").map((s) => s.provider.displayName).join(" or ")}` : ""}, behind a link anyone opens. Sign in to list them here:
        </p>
      )}
      {signedIn.map((s) => <ProviderGroup key={s.provider.name} state={s} getCurrentView={getCurrentView} />)}
      {signedIn.length > 0 && signedIn.length < states.length && (
        <p className="flex items-center gap-1 px-1 text-[10px] text-muted-foreground"><LogIn className="h-3 w-3 shrink-0" />Also sign in to</p>
      )}
      <RemoteSignInButtons states={states} />
      <p className="px-1 text-[10px] text-muted-foreground break-words">Another AT Protocol server, or someone else's views: Share → Save view.</p>
    </div>
  )
}
export default RemoteBookmarksGroup

export type RemoteSort = "recent-desc" | "recent-asc" | "name"

/** The gallery's remote views: one heading per signed-in provider, cards or
 *  rows. Signed out everywhere: the sign-in buttons. */
export const RemoteGallerySection: React.FC<{ view: "grid" | "list"; sort: RemoteSort; containerClassName: string }> = ({ view, sort, containerClassName }) => {
  const states = useRemoteViews()
  useEffect(() => { loadRemoteOnce() }, [])
  const signedIn = states.filter((s) => s.user)
  const sortItems = useMemo(() => (items: SavedViewItem[]) => [...items].sort((a, b) => {
    if (sort === "name") return a.title.localeCompare(b.title)
    const ta = Date.parse(a.createdAt ?? "") || 0, tb = Date.parse(b.createdAt ?? "") || 0
    return sort === "recent-asc" ? ta - tb : tb - ta
  }), [sort])
  if (signedIn.length === 0) {
    return (
      <div className="space-y-2 max-w-md">
        <p className="text-sm text-muted-foreground">Remote bookmarks are views saved in your own account, behind a link anyone opens. Sign in to see them:</p>
        <RemoteSignInButtons states={states} />
      </div>
    )
  }
  return (
    <div className="space-y-4">
      {signedIn.map((s) => {
        const Icon = PROVIDER_ICONS[s.provider.name]
        return (
          <div key={s.provider.name}>
            <h3 className="mb-1.5 flex items-center gap-1.5 truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Icon className="h-3 w-3 shrink-0" />{PROVIDER_SHORT[s.provider.name]}
              <span className="normal-case tracking-normal font-normal truncate">{s.user?.name}</span>
              {s.loading && <Loader2 className="h-3 w-3 animate-spin shrink-0" />}
            </h3>
            {s.items && s.items.length === 0 && <p className="text-sm text-muted-foreground">No saved view yet.</p>}
            {s.error && <p className="text-sm text-destructive break-words">{s.error}</p>}
            {s.items && s.items.length > 0 && (
              <div className={containerClassName}>
                {sortItems(s.items).map((item) => <RemoteViewItem key={item.id} state={s} item={item} variant={view === "grid" ? "card" : "row"} />)}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** A local bookmark's "save to remote" menu: the signed-in providers. */
export const SaveToRemoteMenu: React.FC<{ title: string; search: string; thumb?: string | null; onDone: () => void }> = ({ title, search, thumb, onDone }) => {
  const states = useRemoteViews()
  const [busy, setBusy] = useState<CloudProviderName | null>(null)
  const save = async (s: RemoteProviderState) => {
    setBusy(s.provider.name)
    try {
      await uploadToRemote(s.provider, { title, search, thumb })
      onDone()
    } catch (err) {
      fail(`Could not save to ${s.provider.displayName}`, err)
    } finally {
      setBusy(null)
    }
  }
  const signedIn = states.filter((s) => s.user)
  return (
    <div className="space-y-1.5 min-w-0">
      <p className="text-xs font-medium break-words">Save "{title}" to</p>
      {signedIn.map((s) => {
        const Icon = PROVIDER_ICONS[s.provider.name]
        return (
          <button key={s.provider.name} type="button" onClick={() => void save(s)} disabled={busy !== null} className={cn(chip, "w-full justify-start")}>
            {busy === s.provider.name ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <Icon className="h-3.5 w-3.5 shrink-0" />}
            <span className="truncate">{s.provider.displayName}</span>
            <span className="ml-auto truncate text-[10px] font-normal text-muted-foreground">{s.user?.name}</span>
          </button>
        )
      })}
      {signedIn.length === 0 && <p className="text-[11px] text-muted-foreground break-words">Signed in nowhere yet:</p>}
      <RemoteSignInButtons states={states} />
    </div>
  )
}
