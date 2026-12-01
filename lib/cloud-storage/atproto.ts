// The AT Protocol saved views (lib/view-sharing.ts) as one provider among
// the cloud ones. The Share dialog keeps its own AT Protocol panel
// (SavedViewPanel.tsx: signing in with a handle, listing another account's
// views, posting to Bluesky); this wrapper is the same behaviour through the
// common shape, for code that handles every provider alike.
import type { ViewRecord } from "../atproto-view"
import * as vs from "../view-sharing"
import type { CloudProvider, SavedViewItem, UploadViewInput, UploadViewResult } from "./provider"

const toItem = (v: vs.SavedViewList["views"][number]): SavedViewItem => ({
  id: v.ref.rkey,
  title: v.record.title,
  createdAt: v.record.createdAt,
  appMode: typeof v.record.params.appMode === "string" ? v.record.params.appMode : undefined,
  thumbnailUrl: v.thumbnailUrl,
  hasThumbnail: !!v.thumbnailUrl,
  link: v.link,
  loadParams: v.ref,
  thumbnailRef: v.record.thumbnail,
})

export const atproto: CloudProvider = {
  name: "atproto",
  displayName: "Bluesky (AT Protocol)",
  storageMessage: "One public record of your own AT Protocol account (Bluesky or any other server), not posted to your feed. Anyone opens its short link without signing in.",
  shareMakesPublic: false,
  unavailableReason: () => vs.signInUnavailableReason(),
  hasSharingUrl: () => true,
  getUser() {
    const s = vs.session()
    return s ? { id: s.did, name: s.handle ? `@${s.handle}` : s.did } : null
  },
  async login(opts) {
    if (!opts?.handle?.trim()) throw new Error("Type your handle first (alice.bsky.social).")
    await vs.signIn(opts.handle.trim()) // leaves the page
    return null
  },
  logout: () => vs.signOut(),
  async uploadView(input: UploadViewInput): Promise<UploadViewResult> {
    const r = await vs.saveView({ title: input.title, thumbnail: input.thumbnail, pageHref: input.pageHref })
    return {
      item: { id: r.ref.rkey, title: r.title, createdAt: new Date().toISOString(), hasThumbnail: r.hasThumbnail, link: r.link, loadParams: r.ref },
      thumbnailError: r.thumbnailError,
    }
  },
  async listViews() {
    const out: SavedViewItem[] = []
    let cursor: string | undefined
    do {
      const page = await vs.listViews(undefined, cursor)
      out.push(...page.views.map(toItem))
      cursor = page.cursor
    } while (cursor && out.length < 500)
    return out
  },
  async downloadView(item): Promise<ViewRecord> {
    return (await vs.loadView(item.loadParams as vs.ViewRef)).record
  },
  deleteView: (item) => vs.deleteView(item.loadParams as vs.ViewRef),
  async renameView(item, title) {
    return { title: await vs.renameView(item.loadParams as vs.ViewRef, title) }
  },
  async getShareUrl(item) {
    if (item.link) return item.link
    const v = await vs.loadView(item.loadParams as vs.ViewRef)
    return vs.linkForView(v.ref, v.record)
  },
  getManagementUrl() {
    const s = vs.session()
    return s ? `https://pdsls.dev/at://${s.did}/com.iconem.terrainviewer.view` : null
  },
}
