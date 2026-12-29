# Terrain Viewer desktop (experimental)

The web app packaged as a desktop application with [Electrobun](https://blackboard.sh/electrobun/): the system webview (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux) showing the Vite build, no bundled Chromium, so the installer is small. The point is working offline on local data: a COG picked from disk opens through the app's own file picker, and every mode runs in the browser engine. Online sources (Mapterhorn, basemaps, WMS services) still need the network.

Status: a first attempt. Not signed, not notarized. The workflow attaches the bundles to the rolling `desktop-latest` release; since 2026-10-03 it only runs on demand (the schedule and the macOS / Linux jobs are paused for Actions minutes), so bundles are built locally for now: `pnpm build`, copy the docs export into `dist/docs` for the full variant, then from a plain copy of `desktop/` (see the worktree note below) `node gen-config.mjs --docs=bundled|online && hutch electrobun build --env=stable && bash ci-bundle.sh <bundled|online> <with-offline-docs|light-online-docs>`, and `gh release upload desktop-latest out/* --clobber`.

## Build

Electrobun builds for the machine it runs on: one build per platform, on that platform. Targets: macOS arm64, Windows x64, Linux x64 and arm64.

```bash
# 1. the web app
pnpm install && pnpm build          # writes dist/

# 2. Hutch, Electrobun's build CLI (once)
curl -fsSL https://hutch.blackboard.sh/hutch/install.sh | sh                 # macOS, Linux
& ([scriptblock]::Create((irm https://hutch.blackboard.sh/hutch/install.ps1)))  # Windows PowerShell

# 3. the desktop bundle
cd desktop
node gen-config.mjs                  # electrobun.config.ts from dist/ (a copy entry per file)
hutch run install
hutch electrobun build --env=stable  # artifacts/ : .dmg / setup .exe / self-extracting installer
```

`hutch electrobun dev` opens the window on the current dist without packaging.

## What the build writes, and where

Hutch writes everything inside `desktop/` (or wherever the config lives), never into the app's `dist/`:

- `build/stable-win-x64/TerrainViewer/` (`.app` on macOS): NOT a runnable app on Windows and Linux. Its `bin/launcher.exe` is the self-extracting installer stub and `Resources/` holds the real app as one `.tar.zst`; run from there without the payload it reports "the installer package is incomplete". The real app layout (`bin/launcher.exe`, `bin/cottontail.exe`, `Resources/main.js`, `Resources/app/views/app/`...) is what that archive unpacks to, and it runs from any folder: `ci-bundle.sh` unpacks it for the Portable zip (verified from `C:	mp` on 2026-10-01). There is no single-file executable.
- `build/stable-win-x64/Terrain Viewer-Setup.exe`, the `.tar.zst` update archive and `update.json`: the installer and the updater feed (`.dmg` on macOS, self-extracting `.tar.gz` on Linux).
- `artifacts/`: the distributable files only, e.g. `win-x64-TerrainViewer-Setup.zip`; this is what the workflow uploads.

## Icon, docs, fullscreen

- `icons/` holds `public/favicon.svg` rasterised (`.cache/pw/favicon-png.mjs` at 1024 px, then Pillow): `icon.ico` (16-256 px) for the Windows installer, shortcut and taskbar, `icon.iconset/` for the macOS `.app` (converted by `iconutil` on the runner), `icon.png` (512 px) for the Linux desktop entry. `gen-config.mjs` points `build.win.icon`, `build.mac.icons` and `build.linux.icon` at them.
- Docs: when `dist/docs/index.html` exists (the workflow merges the Next export there like the Pages deploy does), `gen-config.mjs` bundles it and the sidebar's Documentation button resolves to `views://app/docs/` offline; `src/bun/index.ts` opens `target="_blank"` links to `views://` in a second window and http(s) ones in the system browser. Untested: whether the `views://` handler serves `index.html` for a directory URL (the docs export uses trailing-slash URLs). If `views://app/docs/` shows nothing, the fix is a `will-navigate` rewrite to `.../index.html` or serving the docs from a local port.
- Fullscreen: the map's fullscreen button uses the browser Fullscreen API on the map container. WebView2 and WKWebView implement it inside the webview (the element fills the window's content area); whether the native window frame drops needs a check - Electrobun has `BrowserWindow.setFullScreen()` for that, not wired yet.

The GitHub workflow `.github/workflows/desktop.yml` runs the same steps on a macOS, a Windows and an Ubuntu runner (Mondays 04:00 UTC, or on demand) through `ci-bundle.sh`, twice per platform: once with the docs export bundled (`gen-config.mjs --docs=bundled`, files named `TerrainViewer-with-offline-docs-v<YYYY.MM.DD>-<Setup|Portable>-<platform>.<ext>`) and once without it (`--docs=online`, `TerrainViewer-light-online-docs-v<date>-...`, about 180 MB smaller), where `views://app/docs/` is the one-page stand-in `online-docs/index.html` that opens the website in the system browser. A `release` job then re-creates the `desktop-latest` release with every bundle attached, whichever platforms succeeded, plus the full build's updater feed (`stable-<platform>-update.json`, `.tar.zst`), which `release.baseUrl` in the generated config points at; the light build, installers and feed (same file names), goes to the `desktop-latest-light` release (its `baseUrl`). Each installed build updates itself at the next launch after a newer release. On Windows `ci-bundle.sh` also turns Hutch's Setup zip into one self-contained `Setup.exe` by appending the payload to the stub with Electrobun's embedded markers. `src/bun/index.ts` sets the window's title-bar icon through user32 over `bun:ffi` (Electrobun leaves it unset on Windows) and mirrors the page's fullscreen state onto the window.

## Building from a git worktree

`hutch electrobun build` failed with `could not project the Electrobun 2.0.2 devkit: AccessDenied` when run inside a git worktree checkout (a `.t3/worktrees/...` path on Windows), and succeeded from a plain copy of this folder in `C:\tmp` (2026-09-30, a 36 MB `win-x64-TerrainViewer-Setup.zip` in `artifacts/`). If the build fails that way, copy `desktop/` and `dist/` (as `../dist`) somewhere plain and build there; the GitHub runners are plain checkouts.

On Windows run the build from PowerShell or cmd, not Git Bash: the release step shells out to `tar`, and Git Bash puts GNU tar first in PATH, which fails with `command failed: tar` / `ReleaseCommandFailed` after the bundle is already built; Windows' own bsdtar (`C:\Windows\System32	ar.exe`) works. `desktop/hutch.lock` is committed (CI runs `hutch run install` frozen, which fails without it); regenerate it with `hutch install` after changing `package.json`.

## Local tile service

`src/bun/tile-service.ts` runs the tile service (Settings > Tile service, Service (desktop app), port 3400 by default, off by default) as a child Node process on `Resources/app/tile-service/`. `ci-bundle.sh` stages that folder with `python ../qgis-plugin/make_zip.py --server-dir <platform> tile-service` (needs `cd tile-server && pnpm install && node build.mjs` first, which `desktop.yml` does) and `gen-config.mjs --tile-service=required` adds a copy entry per file. A local build without the folder still works; the setting then says the service is missing.

## Known unknowns

- Web Workers and the custom `views://` scheme: MapLibre and the COG reader run workers, and a custom scheme may not allow them in every system webview. If a build opens on a blank map, that is the first thing to check; the fallback is serving `dist/` from a local HTTP port in the main process instead of `views://`.
- WebGL 2 is required (MapLibre 6); all three system webviews have it.
- Linux needs GTK 3, WebKitGTK 4.1, Ayatana AppIndicator and librsvg at runtime.
- macOS Gatekeeper refuses an unnotarized download: System Settings > Privacy & Security > Open Anyway (or right-click, Open), or sign and notarize with an Apple Developer ID (secrets and steps: the docs page, "Signing and notarizing later").
- macOS: `ci-bundle.sh` re-signs the `.app` ad hoc (Electrobun's signature is broken), remakes the `.dmg` around it and builds a non-relocatable `Installer.pkg` (`pkgbuild`); the workflow installs each `.pkg` from a quarantined copy and fails if the installed app is quarantined. Users: the `.pkg` (blocked once, then Open Anyway; the installed app opens normally), or the `.dmg` plus `xattr -cr` on the dragged app. The updater feed is the self-extractor's payload and is not affected by the re-signing.
- The `.dmg` is the drag-to-install window (the app, a link to /Applications, an arrow), laid out by `dmg-settings.py` with dmgbuild in a venv (`.dmgvenv/`); without dmgbuild, hdiutil packs the same two items in Finder's default layout.

## Files left out of the bundles, and testing an update

`gen-config.mjs` leaves out the `dist/` folders listed in `WEB_ONLY` (`bathymetry/` and `hosted-terrain/`: the app reads INFOMAR's grids and the heights we host from the website by absolute address), and `desktop.yml` sets `DATASETS_SKIP=public/bathymetry,public/hosted-terrain` so they are not downloaded either. For a local desktop build: `DATASETS_SKIP=public/bathymetry,public/hosted-terrain pnpm build`.

## OpenCities' landmark models: inside the full build, from the website in the light one

`dist/landmarks/` (`opencities.bin`, 29 MB, every model one after the other, and its list `opencities.json`) is copied into the full build only (`--docs=bundled`); `ci-bundle.sh` passes `--landmarks=required`, which refuses a `dist/` without the two files. The light build leaves the folder out (`WEB_ONLY`) and reads both from the website, as before.

The page reads one model at a time with a Range request, and `views://` cannot answer one: it loads the file whole and answers 200 (28.9 MB and 3.6 s for one model, measured 2026-12-27). So in the full build the main process serves the two files itself (`serveLandmarks` in `src/bun/index.ts`): `Bun.serve` on `127.0.0.1`, a port the system picks, these two names only, `Bun.file(path).slice(from, to)` for a Range (206), CORS headers since the page is `views://app`, and `Cache-Control: no-store` (WebView2's cache failed two slices of 23 asked together, `ERR_CACHE_OPERATION_NOT_SUPPORTED`, when it was allowed to keep them). The page asks where the copy is (host-message `landmarks-local`, answered by a `tv-desktop-landmarks` event whose `url` is empty in the light build) and reads the website instead when it gets no address, when the local list cannot be read, or when a slice fails and the website has the same pack (`lib/landmark-sources.ts`, `openCitiesLocal`).

Measured on Windows, 2026-12-29, local builds without the tile service, with the docs export of 2026-11-14: the full payload (`-Setup.tar.zst`) went from 210.2 MB to 237.8 MB, the light one stays at 36.1 MB. In the unpacked full build with `terrain-viewer.iconem.com` blocked, Warsaw with OpenCities alone drew from 1 request for the list and 23 slices (206, 275 KB together, the largest 54 KB), none to the website. Not run on macOS or Linux: if `Bun.serve` or a fetch of `http://127.0.0.1` from the webview fails there, the page falls back to the website.

To test the updater on Windows without touching an installed app or a release: build twice with two `BUILD_VERSION`s after replacing, in the generated `electrobun.config.ts`, the identifier (`com.iconem.<something>`, the prefix `selfUpdating` looks for), the name and `release.baseUrl` (`http://127.0.0.1:<port>`); serve the second build's `artifacts/` there; run the first from `%LOCALAPPDATA%\<identifier>\stable\app`. Limit the local server to about 15 MB/s: the runtime's fetch drops a loopback download that arrives at full speed ("The socket connection was closed unexpectedly").
