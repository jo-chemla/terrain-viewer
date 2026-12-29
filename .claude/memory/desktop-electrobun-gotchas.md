---
name: desktop-electrobun-gotchas
description: Electrobun 2.0.2 desktop app gotchas on Windows - no new-window handler in the WebView2 wrapper (window.open pops a bare WebView2 window, "new-window-open" never fires), how to drive the installed app over CDP, where the updater logs, shortcut-name collision between the two variants
type: project
---

Written 2026-10-02 after reproducing the "docs open in a strange window" report on the light Windows build.

**window.open on Windows never reaches the main process.** Electrobun 2.0.2's `nativeWrapper.cpp` (win) has no `NewWindowRequested` handler, so WebView2 opens its own bare popup window for `window.open(url, "_blank")` and `target="_blank"` anchors, and the `"new-window-open"` webview event (which `src/bun/index.ts` uses to send links to the system browser and the bundled docs to their own window) only fires from the preload's cmd-click path. Fix in place: `lib/desktop-bridge.ts` `routeNewWindowsThroughHost()` overrides `window.open` and captures `_blank` anchor clicks when `__electrobunSendToHost` exists, sending `{type:"open-external", url}`; the main process's host-message handler calls `openUrl()`. The stand-in docs page (`desktop/online-docs/index.html`) does the same. Keep the `new-window-open` listener for macOS/Linux.

**Driving the installed app for a reproduction.** Launch `launcher.exe` with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`, then Playwright `chromium.connectOverCDP("http://127.0.0.1:9333")` (scripts in `.cache/pw/desktop-*.mjs`): `http://127.0.0.1:9333/json` lists the page targets, so a popup shows up as a second page with an empty title. Closing the window via `CloseMainWindow()` leaves `msedgewebview2.exe` orphans but relaunch works.

**Updater.** Every updater step is logged to `%LOCALAPPDATA%\<identifier>\stable\updater.log`; the full cycle (download at launch 1, apply at launch 2 with a self-relaunch after ~25 s, "already on latest" at launch 3) was verified on 2026-10-02. The light build has no feed (`baseUrl` empty) by design.

**Two variants, one shortcut name.** The installer names the Desktop and Start menu shortcuts after `app.name`; with both variants named "Terrain Viewer" the second install overwrote the first's shortcut and an uninstall removed it. `gen-config.mjs` names the light build "Terrain Viewer Light" since fa3dc8d.

**Why:** three hours were lost assuming the `new-window-open` handler ran; nothing in Electrobun's docs says Windows lacks it.

**How to apply:** any new "open in browser" feature in the desktop app must go through the host-message route, not `window.open`; verify on the installed Windows build over CDP, not in the agent browser.

**Pinning pinned cottontail.exe (2026-10-10).** The window belongs to the
runtime process (cottontail.exe owns the HWND; launcher.exe only starts it),
so pinning the running app to the taskbar pinned cottontail.exe, which run on
its own prints its usage. Windows matches a running window to a Start menu
shortcut by AppUserModelID; the installer's shortcuts (target launcher.exe)
carry none. Fix in src/bun/index.ts: `SetCurrentProcessExplicitAppUserModelID`
over shell32 before the window is created, with `<identifier>.<channel>`
(com.iconem.terrain-viewer-light.stable), and once per install a PowerShell
script (written to the channel root, started with ShellExecuteW since the
runtime has no child_process) that sets System.AppUserModel.ID on every
.lnk targeting launcher.exe through IShellLink's IPropertyStore (tested by
hand on the installed light shortcuts: set 0, commit 0, read back). A marker
file aumid-shortcuts.txt in the channel root stops the rerun. Not verified
on an installed build yet: pin after the next update and check the pin's
target is launcher.exe.
Version 2 (2026-11-30): SetValue returns S_FALSE (1) when the id is already
on the .lnk, which v1 counted as failure, so its marker never got written
and PowerShell ran at every launch; any HRESULT >= 0 is success now and the
marker (aumid-shortcuts-v2.txt, new name so v1 installs run once more) is
written after every run, failures included, logged in aumid-shortcuts.log.
It also repairs old pins: a .lnk under User Pinned (taskbar), Start menu or
desktop whose target is this install's cottontail.exe is retargeted to
launcher.exe (working dir bin, no arguments) and gets the id. Tested on fake
shortcuts with APPDATA/USERPROFILE sandboxed: hr 0 then hr 1 on the rerun.
installer.iss (winget/Inno) sets AppUserModelID: Iconem.TerrainViewer on its
Start menu shortcut directly. Typecheck needs `hutch electrobun build` first
(.hutch/devkit, electrobun types); without it tsc reports 3 errors at HEAD.

**Local COG in the installed app (2026-10-10).** Driving it over CDP works
for file inputs too, but Playwright's `setInputFiles` refuses files over
50 MB on a CDP connection: send `DOM.setFileInputFiles` on the input's node
yourself (same machine, so the path works). The cog-local flow registers
and selects a file in under a second; drawing needs an EPSG:3857 tiled
file (the reader throws for a projected CRS and reads a geographic file's
degrees as metres, which flew the map to null island before the toast).

**Command-line file argument (2026-10-10).** `launcher.exe <path>.json|.zip`:
the main process keeps the first existing path, the page asks with the
host-message `open-file-request` at every load (lib/desktop-bridge.ts), the
main answers once (so the import's reload does not re-import). First version
sent the bytes as base64 in 2 MB `executeJavascript` pieces with a 200 MB cap;
replaced the same day by a fetch: the main hard-links the file (copyFileSync
when linkSync fails, another volume) into
`<execDir>/../Resources/app/views/app/open/<base36 time>.<ext>` and dispatches
`tv-desktop-open-file` `{ name, url: "views://app/open/<file>", size }` (or
`{ name, error }`); the page fetches it (same origin), `arrayBuffer()`,
sends `open-file-done` (the main removes the link), then runs
lib/project-export.ts `importProjectBytes`, the Import button's path. The
folder is emptied at launch too. Why it should serve: libNativeWrapper.dll
(2.0.2, win) `loadViewsFile` tries app.asar first, then a flat read under
`Resources/app/views/` (with a "path escapes views root" check), loads the
whole file into an HGlobal stream (no Range, memory = file size), sets the
Content-Type from the extension and `Access-Control-Allow-Origin: *`; the
installed light build has no app.asar. Cottontail 0.6/0.7 has linkSync,
copyFileSync, rmSync. Checked on the dev server (dispatching the event with
a served URL); not yet on an installed build (argv reaching cottontail, the
views:// read of the linked file, writing into a macOS .app bundle, which
may be read-only or upset the ad-hoc signature; fallback if it fails: a
one-shot server on 127.0.0.1 with CORS). The first version's commit
also fixed the query argument's regexes, which
had lost their backslashes (`/^?[^s]+$/`) so index.ts did not parse at all:
run `node_modules/.bin/esbuild --loader=ts < desktop/src/bun/index.ts` after
editing that file, since the desktop folder has no tsc here.

**launcher.exe drops its arguments (2026-10-10, Electrobun 2.0.2, Windows).**
Driven on the installed light build: `launcher.exe C:\...\project.json`
starts `cottontail.exe "...\Resources\main.js"` with no further argument, so
`process.argv` in the main process never sees what the user typed (both the
query and the file argument did nothing). The launcher exports
`ELECTROBUN_LAUNCHER_PID`; the main now reads that process's command line
through ntdll `NtQueryInformationProcess(..., 60 /* ProcessCommandLineInformation */)`
(fallback: the parent pid from ProcessBasicInformation, only if its argv[0]
is launcher.exe) and splits it with the Windows quoting rules. The FFI calls
were checked under the installed cottontail runtime with a standalone probe
(`.cache/desktop-test/launcher-args-probe.js`): a quoted path with spaces
and a `?lat=...` query came back whole. Runtime serving works: a file hard-
linked into `Resources/app/views/app/open/` at runtime is served by
views:// (flat read from disk, HTTP 200, content type text/javascript for
.json, harmless). The served copy was sometimes left behind when the page's
`open-file-done` got lost in the reload; the main now also removes it on
the page's next `open-file-request` (the reload asks again).
Verified on the installed light build after 0433462 (2026-10-10, run4):
project file, sources list, query, and a path with a space all work through
launcher.exe; the served copy is gone within about a second of the reload.
The launcher's working directory is `...\stable\app\bin`, so relative file
paths resolve there: the docs ask for a full path.

## Update swap fails with AccessDenied while the tile service runs (2026-11-26)

Symptom: Restart and install, the app comes back on the old build and offers
the same update again. `updater.log` in the channel root shows
`error Update to 2026.11.25 failed during swapping: AccessDenied` and the
`.electrobun-update-<id>.result.json` beside it says `"phase": "swapping"`.
Cause: the local tile service (tile-service.ts) runs `node.exe` from inside
`app/Resources/app/tile-service/bin`, and Windows refuses to rename a folder
holding a running program. Closing its stdin on `process.on("exit")` was not
enough (the updater's helper starts while the app is alive). Fix: every
apply goes through `applyDownloaded()` in index.ts, which awaits
`tileService.stopForUpdate()` (stop, wait, kill if it lingers) first and
`resume()`s it if the apply throws. Same-day versions are not the problem:
the updater compares bundle hashes (`2qxajzkz → b4hy1oeq`), not the
date-only version. The page's error toast used to print the feed version
instead of the updater's message (`fold` in lib/desktop-bridge.ts); a
"ready" after a failed swap now carries the reason.

## No Cmd+C on macOS without an application menu (2026-12-16)

Electrobun 2.0.2 calls `NSApp setMainMenu` only from `ApplicationMenu.setApplicationMenu`,
so an app that never calls it has no menu bar items and WKWebView gets no
Cmd+C, V, X, A (the context menu's Copy still works). Fix in index.ts, darwin
only. In `createMenuFromConfig` (nativeWrapper.mm) only the Edit roles get a
default shortcut; quit, hide, minimize and close need an `accelerator`
("Command+Q"; the key is lowercased by the parser, so no Shift slips in).
Quit goes through `applicationShouldTerminate` to the main process's quit
sequence, so the tile service still stops. On Windows and Linux the same call
draws a menu bar in the window: keep it behind the platform check. Read from
the source, not yet run on a Mac.

**Updates, 2026-12-16.** `failed during swapping: AccessDenied` with the tile
service stopped means the app was started again while the helper worked (30 to
60 s with no window): the old build locks `app/` and the helper gives up after
30 s. Reproduced with the 2026-12-01 bundle against a local feed; the launch
guard `updateUnderway()` in src/bun/index.ts leaves when a fresh
`.electrobun-update-<id>.json` has no `.result.json` (the helper writes the
result before it relaunches after a failure). Test recipe: desktop/README.md.
Hutch 0.29 also writes `stable-<platform>-update-v2.json`, read by Electrobun
2.0.6+; 2.0.2 reads `update.json`. The macOS menu bar (`installMacMenu`) was
read against nativeWrapper.mm 2.0.2 but never run on a Mac: a marker file
leaves it out after two launches that died within ten seconds of setting it.

## views:// ignores Range; testing a build without installing it (2026-12-27)

Measured in the light Windows build (Electrobun 2.0.2): `fetch("./landmarks/opencities.bin", { headers: { Range } })` under
`views://app/` answers 200 with the whole file (28.9 MB, 3.6 s), no `Accept-Ranges`. Anything read in slices (a pack, a PMTiles, a
COG) must come from the website or a local port, never from the bundle: see `WEB_ONLY` in gen-config.mjs.

**A local port for a bundled file read in slices (2026-12-29).** The cottontail runtime (0.6.0 and 0.7.3 probed, Bun 1.3.10 API) has
`Bun.serve` and `Bun.file(path).slice(a, b)`: `serveLandmarks` in src/bun/index.ts serves the full build's
`Resources/app/views/app/landmarks/opencities.{bin,json}` on `127.0.0.1`, port 0 (the system picks), with 206 and `Content-Range`,
CORS `*` plus `Access-Control-Allow-Headers: range` (and an answer to OPTIONS), and the page learns the address by a host-message
(`landmarks-local` → event `tv-desktop-landmarks`). WebView2 fetches `http://127.0.0.1:<port>` from `views://app` without complaint.
Send `Cache-Control: no-store` and fetch with `cache: "no-store"`: with `no-cache`, 2 of 23 slices asked together failed with
`net::ERR_CACHE_OPERATION_NOT_SUPPORTED` (a 206 without a validator, which the webview's cache cannot keep). The same pattern would
serve a PMTiles or a COG from the bundle. Not run on macOS or Linux (WKWebView may refuse plain http to 127.0.0.1 from a custom
scheme): the page falls back to the website there.

In a CDP run, `Network.setBlockedURLs` with `*terrain-viewer.iconem.com*` takes the website away from the app alone, and the Network
events give each request's Range, status and size. Moving a folder aside inside `dist/` does not leave it out of a build (it is copied
under its new name): move it out of `dist/`.

To run a build beside the installed apps: after `node gen-config.mjs --docs=online`, replace in electrobun.config.ts the name, the
identifier (`com.iconem.lmtest-…`) and `baseUrl` (empty: no updater), `hutch electrobun build --env=stable` from a plain copy in
C:\tmp (PowerShell), unpack `build/stable-win-x64/*-Setup.tar.zst` with Python's zstandard and start `bin/launcher.exe` with
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>`. It still writes `%LOCALAPPDATA%\<identifier>`: delete it after.
Request headers and sizes: a CDP session with `Network.enable` (Playwright's `page.on("response")` misses views://).
