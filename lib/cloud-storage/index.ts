// The places a view can be saved to, in the order the Share dialog shows
// them. Each provider is enabled only when its public id is in the build's
// .env (VITE_DROPBOX_APP_KEY, VITE_GOOGLE_CLIENT_ID); without it the dialog
// shows no tab for it (AT Protocol is always there). Loaded on demand (the Share dialog's saved-views
// box, a sign-in callback), never in the app's first load.
import { atproto } from "./atproto"
import { dropbox } from "./dropbox"
import { googleDrive } from "./google-drive"
import type { CloudProvider, CloudProviderName } from "./provider"

export const CLOUD_PROVIDERS: CloudProvider[] = [atproto, dropbox, googleDrive]

/** The providers this build can sign in to: AT Protocol always, Dropbox
 *  and Drive only with their public ids. */
export const CONFIGURED_CLOUD_PROVIDERS: CloudProvider[] = CLOUD_PROVIDERS.filter((p) => p.name === "atproto" || !p.unavailableReason())

export function getCloudProvider(name: CloudProviderName): CloudProvider {
  const p = CLOUD_PROVIDERS.find((x) => x.name === name)
  if (!p) throw new Error(`Unknown storage: ${name}`)
  return p
}

export { viewOpenUrl, viewSearch } from "./provider"
export type { CloudProvider, CloudProviderName, CloudUser, SavedViewItem } from "./provider"
export { preloadGoogleIdentity } from "./google-drive"
