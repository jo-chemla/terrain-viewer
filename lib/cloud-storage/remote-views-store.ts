// The remote bookmarks: every configured provider's saved views, read once
// and shared by whoever shows them (the Bookmarks section's Remote group,
// the bookmarks gallery's Remote tab, the Share dialog's Save view box).
// A plain subscribable store (useSyncExternalStore), no jotai: it lives in
// the lazily loaded cloud chunk, never in the app's first load.
import { useSyncExternalStore } from "react"
import { CONFIGURED_CLOUD_PROVIDERS } from "./index"
import type { CloudProvider, CloudProviderName, CloudUser, SavedViewItem } from "./provider"

export interface RemoteProviderState {
  provider: CloudProvider
  user: CloudUser | null
  /** Null until read (or when signed out). */
  items: SavedViewItem[] | null
  loading: boolean
  error: string | null
}

type Snapshot = Record<CloudProviderName, RemoteProviderState>

const listeners = new Set<() => void>()
let snapshot: Snapshot = Object.fromEntries(
  CONFIGURED_CLOUD_PROVIDERS.map((p) => [p.name, { provider: p, user: safeUser(p), items: null, loading: false, error: null }]),
) as Snapshot

function safeUser(p: CloudProvider): CloudUser | null {
  try { return p.getUser() } catch { return null }
}

function emit() { for (const l of listeners) l() }

function patch(name: CloudProviderName, next: Partial<RemoteProviderState>) {
  const cur = snapshot[name]
  if (!cur) return
  snapshot = { ...snapshot, [name]: { ...cur, ...next } }
  emit()
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/** Every configured provider's state, in the Share dialog's order. */
export function useRemoteViews(): RemoteProviderState[] {
  const snap = useSyncExternalStore(subscribe, () => snapshot)
  return CONFIGURED_CLOUD_PROVIDERS.map((p) => snap[p.name]).filter(Boolean)
}

/** Reads one provider's list again (nothing when nobody is signed in). */
export async function refreshRemote(name: CloudProviderName): Promise<void> {
  const cur = snapshot[name]
  if (!cur) return
  const user = safeUser(cur.provider)
  if (!user) { patch(name, { user: null, items: null, loading: false, error: null }); return }
  patch(name, { user, loading: true, error: null })
  try {
    const items = await cur.provider.listViews()
    patch(name, { items, loading: false })
  } catch (err) {
    patch(name, { loading: false, error: (err as Error)?.message || "The list could not be read", user: safeUser(cur.provider) })
  }
}

/** Reads every signed-in provider whose list was never read. */
export function loadRemoteOnce(): void {
  for (const s of Object.values(snapshot)) {
    const user = safeUser(s.provider)
    if (user?.id !== s.user?.id) patch(s.provider.name, { user, items: null })
    if (user && snapshot[s.provider.name].items === null && !s.loading && !s.error) void refreshRemote(s.provider.name)
  }
}

/** A provider's sign-in, list or file changed elsewhere (the Share dialog,
 *  another row): re-read its user and list. */
export function notifyRemoteChanged(name: CloudProviderName): void {
  void refreshRemote(name)
}

export function setRemoteUser(name: CloudProviderName, user: CloudUser | null): void {
  patch(name, { user, items: user ? snapshot[name]?.items ?? null : null, error: null })
  if (user) void refreshRemote(name)
}

/** Drops one item from a list without reading it again (after a delete). */
export function removeRemoteItem(name: CloudProviderName, id: string): void {
  const cur = snapshot[name]
  if (cur?.items) patch(name, { items: cur.items.filter((x) => x.id !== id) })
}

/** Updates one item in place (a link made public). */
export function updateRemoteItem(name: CloudProviderName, id: string, next: Partial<SavedViewItem>): void {
  const cur = snapshot[name]
  if (cur?.items) patch(name, { items: cur.items.map((x) => (x.id === id ? { ...x, ...next } : x)) })
}
