// The shape every place a view can be saved to shares: the AT Protocol (a
// record of the user's own account), Dropbox and Google Drive (two files in
// the user's own storage). The Share dialog's saved-views box drives any of
// them the same way: sign in, save, list (with pictures), open, delete,
// copy a link.
//
// The shape is kepler.gl's cloud-provider class (@kepler.gl/cloud-providers,
// MIT, © contributors to the kepler.gl project: login, getUser, uploadMap,
// listMaps, getMapThumbnail, downloadMap, getShareUrl, getMapUrl,
// getManagementUrl, hasSharingUrl), ported rather than imported: the package
// carries React and @kepler.gl/types, and its map type (datasets, layer
// config) is kepler's own. A view here is the app's query string (see
// lib/atproto-view.ts, ViewRecord).
import { expandedViewUrl, viewRecordToSearch, type ViewRecord } from "../atproto-view"
import { modePageHref } from "../mode-share-url"
import { migrateLegacyUrlKeys } from "../url-keys"

export type CloudProviderName = "atproto" | "dropbox" | "gdrive"

export interface CloudUser {
  /** Stable: an account id, a DID. */
  id: string
  /** For display: a name, a handle. */
  name: string
  email?: string
}

/** One saved view in a provider's list. */
export interface SavedViewItem {
  /** Unique within the provider's list. */
  id: string
  title: string
  /** ISO 8601, when the view was saved. */
  createdAt?: string
  /** The app mode it was saved in, when the list knows it. */
  appMode?: string
  /** A picture of the view: an address an <img> can show, when the list has
   *  one. Providers whose pictures need the user's token fill it lazily
   *  (getThumbnail). */
  thumbnailUrl?: string
  /** Whether the provider knows of a picture to fetch lazily. */
  hasThumbnail?: boolean
  /** The short link, when the view is already public (AT Protocol records
   *  always are). */
  link?: string
  /** What the provider needs to find the view again. */
  loadParams: unknown
  /** The provider's own reference to the picture, where posting needs it
   *  (the AT Protocol blob of a Bluesky post's card). */
  thumbnailRef?: unknown
}

export interface UploadViewInput {
  title: string
  /** The address of the view: its query string is what is saved. */
  pageHref: string
  /** A JPEG picture of the view, or none. */
  thumbnail?: Blob | null
}

export interface UploadViewResult {
  item: SavedViewItem
  /** Saved, but without the picture: why. */
  thumbnailError?: string
}

export interface CloudProvider {
  name: CloudProviderName
  displayName: string
  /** One sentence: where the view goes and who can read it. */
  storageMessage: string
  /** Null when this build can sign in; otherwise why not, for the user. */
  unavailableReason(): string | null
  /** Whether getShareUrl can give a link anyone opens without signing in. */
  hasSharingUrl(): boolean
  /** True when the link makes a private file public (the UI asks first). */
  shareMakesPublic: boolean
  /** Who is signed in, from this browser's storage (no network), or null. */
  getUser(): CloudUser | null
  /** Starts a sign-in. May leave the page (a redirect) or open a popup. */
  login(opts?: { handle?: string }): Promise<CloudUser | null>
  logout(): Promise<void>
  uploadView(input: UploadViewInput): Promise<UploadViewResult>
  /** The signed-in user's saved views, newest first. */
  listViews(): Promise<SavedViewItem[]>
  /** A picture for a list item whose list had none (an object URL). */
  getThumbnail?(item: SavedViewItem): Promise<string | undefined>
  downloadView(item: SavedViewItem): Promise<ViewRecord>
  deleteView(item: SavedViewItem): Promise<void>
  /** Renames a saved view: its record's title (and its file names, where
   *  the list reads the title from them). The link stays the same. Returns
   *  what changed in the list item. Absent where renaming is not supported. */
  renameView?(item: SavedViewItem, title: string): Promise<Partial<SavedViewItem>>
  /** A link anyone opens: shares the file publicly where it must. */
  getShareUrl(item: SavedViewItem): Promise<string>
  /** The provider's own page of the user's saved files, if any. */
  getManagementUrl(): string | null
}

/** The query string a view applies in place (the Bookmarks section opens a
 *  remote view without reloading the page): the record's parameters, old
 *  key spellings renamed. */
export function viewSearch(record: Pick<ViewRecord, "params">): string {
  const params = viewRecordToSearch(record)
  migrateLegacyUrlKeys(params)
  return params.toString()
}

/** The address that opens a view in this app: the page of the view's mode,
 *  with the record's parameters as its query. */
export function viewOpenUrl(record: Pick<ViewRecord, "params">, rootHref: string): string {
  const mode = record.params?.appMode
  return expandedViewUrl(modePageHref(rootHref, typeof mode === "string" ? mode : undefined), record, migrateLegacyUrlKeys)
}
