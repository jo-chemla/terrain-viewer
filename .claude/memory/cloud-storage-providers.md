---
name: cloud-storage-providers
description: Saved views in Dropbox / Google Drive next to AT Protocol (lib/cloud-storage/): kepler.gl-shaped provider interface, why the kepler package is not imported, what was verified (CORS by curl) and what was never run (a real sign-in)
type: project
---

# Cloud storage providers (2026-11-29)

The Share dialog's saved-views box is provider tabs (`components/TerrainControlPanel/CloudViewsPanel.tsx`): Bluesky (the existing `SavedViewPanel.tsx`, `embedded`), Dropbox, Google Drive. Same beta flag as AT Protocol (`atprotoBetaEnabledAtom`).

- Interface: `lib/cloud-storage/provider.ts`, kepler.gl's `Provider` shape ported (credit in the header). `@kepler.gl/cloud-providers` is tiny but depends on React 19 + `@kepler.gl/types`, and its `MapData` is kepler's: not imported.
- A view file is the AT Protocol `ViewRecord` as JSON (`buildViewRecord`, so credential masking applies) + a sibling JPEG; names `<title> <YYYYMMDD-HHMMSS>.tvview.json/.jpg`.
- Dropbox: PKCE redirect to the site ROOT (`?code&state=dbx.…`, settled in `src/main.tsx` before React), App-folder app, plain fetch (no SDK). Drive: GIS token client popup (script preloaded when the tab shows, or the popup is blocked), `drive.file`, folder "Terrain Viewer", metadata in `appProperties`.
- Public links: `?view=dropbox/<id>/<rlkey>/<name>` read from `dl.dropboxusercontent.com` (ACAO `*`); `?view=gdrive/<id>` needs `VITE_GOOGLE_DRIVE_API_KEY` (Drive API answers the origin with a key; no keyless CORS-open address). Without the key the Drive tab has no Copy link.
- Enabled only when `VITE_DROPBOX_APP_KEY` / `VITE_GOOGLE_CLIENT_ID` are in the build (deploy: `ENV_FILE_CONTENT` secret). Registration steps: `docs/content/docs/features/cloud-storage.mdx`.
- Verified: CORS of content.dropboxapi.com, dl.dropboxusercontent.com, googleapis drive (curl). Never run: a real Dropbox or Google sign-in, upload, share (no app registration existed).

Tests: `node scripts/test-lib.mjs lib/cloud-storage/view-file.test.ts`. Related: [[atproto-view-sharing]].
