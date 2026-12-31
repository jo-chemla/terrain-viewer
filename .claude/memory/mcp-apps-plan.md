---
name: mcp-apps-plan
description: Terrain Viewer MCP server in mcp/ (fifteen tools, an MCP Apps view running the app, marks and areas as GeoJSON since 2026-12-31, ready for a public host but not deployed); what Claude allows for framed sites, what was tested, what is left (deploy on Fly.io or an Iconem server, directory listing, claude.ai, ChatGPT)
type: project
---

# Terrain Viewer as an MCP App

`mcp/` (standalone pnpm root, see its README). Tools: `open_view` (MCP Apps
view), `geocode` (Nominatim), `datasets_covering`, `catalog_items`,
`screenshot` (playwright-core driving an installed Chrome, or `CHROME_PATH`).
Server `instructions` tell the model the order (geocode, optionally
datasets_covering, open_view) and which modes fit which subject.

## Facts found the hard way

- **Claude blocks framed websites for local servers, always.** A remote
  custom connector may frame one only after the user allows the origin, for a
  limited set of organizations, in the unified Chat and Cowork experience; a
  directory connector only under a Verified listing. Source:
  claude.com/docs/connectors/building/mcp-apps/embedded-sites. A refused frame
  paints white and nothing tells the page. So `view.html` frames the app only
  when `app.getHostCapabilities().sandbox.csp.frameDomains` lists the origin;
  otherwise it calls the `screenshot` tool (`app.callServerTool`) and shows
  the picture. Host says nothing: picture plus a "Try the live view" button.
- For a remote connector the site must allow framing: `ui.domain` on the
  resource (sha256 of the server URL, first 32 hex, `.claudemcpcontent.com`)
  and `frame-ancestors` for that host and `https://claude.ai`. GitHub Pages
  sends no such header today, so everyone may frame it.
- ext-apps 2.0.4 pairs with the v2 split SDK (`@modelcontextprotocol/server`,
  `/node`, `/client`), not `@modelcontextprotocol/sdk`. The sandbox blocks
  network scripts: `server.mjs` inlines `ext-apps/app-with-deps` in the page.
- `catalog_items` runs the app's own `loadCatalogTicks`: `tile-server/build.mjs`
  bundles `tile-server/app-lib.ts` with esbuild into `tile-server/generated/` (not tracked),
  `import.meta.env` defined empty so no key can enter; Planet answers nothing
  there, by design. It needs the root `node_modules`.
- The app in a frame with no origin (sandbox without allow-same-origin):
  `new Worker(url)` throws, module workers from a blob too. `index.html`'s
  first script swaps storage for memory and starts workers through a blob
  (`importScripts`) or a `data:` URL (`import`). Verified on the live build
  through a local proxy. `?tvRelayErrors=1` posts the frame's errors to its
  parent, for such tests. Vite dev cannot be used for this test (its client
  breaks in that worker): proxy the live build and inject the script.

## Tested 2026-11-19

- `pnpm test`: five tools over stdio against live services.
- Claude Desktop, local server, plain-language request: the model called
  `open_view` and `screenshot` unprompted; the view rendered; the frame was
  blank (the rule above). The picture fallback was verified in
  `host-test.mjs` (HOST_FRAMES=deny), not yet seen in Claude Desktop.
- Driving Claude Desktop with agent-desktop collides with Jonathan typing:
  headed input needs the foreground. Ask him to send the test message.
- Claude Desktop's config has a `terrain-viewer` entry (backup beside it,
  `claude_desktop_config.json.bak-2026-11-19`).

## Remote connector test by Jonathan (2026-11-19)

Added the Cloudflare tunnel address as a custom connector: Claude did not
ask to allow terrain-viewer.iconem.com, so no framed app. Per Claude's
docs the framed site also needs a conversation in the "unified Claude
experience" (chat and Cowork in one; Team/Enterprise owners switch it in
Organization settings > Capabilities, "Chat and Cowork unified"), and is
only on for a limited set of organizations: there is no other switch. The
console line starting `[mcp-ext-apps-host]` that names `frameDomains` says
which case applies. Jonathan saw the picture, not the interactive map; not
known whether the view asked for a computed mode (picture is then the
default) or the map failed there.

Picture speed: one shared browser context (HTTP cache), results cached ten
minutes by URL and size, `open_view` starts the render before the page
asks, and the app sets `window.__tvBusy` / `__tvIdleSeen` (TerrainViewer
onLoad) so the picture is taken when the maps are idle. About 4 to 6 s
with the signal, which the live site only has after a deploy.

## Since 0.3.0 (2026-11-19, later the same day)

Ten tools: plus `compare_sources`, `imagery_dates`, `search_stac`,
`elevation` (points or a profile, several sources), `export_geotiff`
(`mcp/data-tools.mjs`). `view.html` has three displays: an interactive
MapLibre map drawn by the page (maplibre-gl 5 classic build inlined, its
worker from a blob: works in a frame without an origin; v6 is ESM with a
separate worker and does not), the exact picture, the framed app. The map
draws hillshade, 3D and imagery on tile datasets only; `map.exact` in the
tool result says whether that is the whole view. Elevation values are read
by decoding tiles in a headless page (no native image library in Node).
Playwright's "networkidle" never comes on the app (background metadata
polling): `screenshot` waits for tile requests to go quiet instead.
Not yet seen: the interactive map inside Claude itself.

## Next

A public HTTPS host (`mcp/Dockerfile`, untested; Jonathan chooses where),
then claude.ai and ChatGPT as a custom connector. A real interactive map
inside the view itself (MapLibre with `connectDomains` for the tiles) would
show live in every host, without framing the site.

**Why:** the skill only composes links; a server runs the lookups and shows
the result in the chat. See [[reminders]].

## Framing refused, app loaded in the view instead (2026-11-20)

Jonathan tested a custom connector on a personal Max plan and on a team with
"Chat and Cowork unified" on: Claude reported an empty `frameDomains` both
times and never asked. Console: "Not among the sites that Claude allows this
connector to show". No admin setting exists for it. Routes left: a Verified
directory listing (needs a permanent host; steps in the MCP server docs
page), or not framing at all.

"App here (test)" in `mcp/view.html` does the second: the view sets its own
address to the embed parameters (`history.replaceState`), adds a `<base>` to
the site, loads the site's stylesheets and entry module (names read from the
deployed `index.html` by `appAssets()` in `server.mjs`), and mounts the app in
`#root`. Needs the site in `resourceDomains` and `connectDomains`, plus every
host the app reads (`APP_EXTRA_ORIGINS`, incomplete). Found with
`host-test.mjs` (HOST_ORIGIN, HOST_WASM switches):

- A worker whose first script is `import "<site url>"` is checked against
  `worker-src`, not `script-src`: refused when the host only lists the site
  for scripts. MapLibre 6 makes exactly that blob for a cross-origin worker
  URL. The view replaces it with a classic blob worker that does a dynamic
  `import()` (checked against `script-src`) and replays the messages received
  meanwhile. Works with and without an origin.
- After a deploy the asset names change: a stale name is a 404 and the app
  never starts (cache of five minutes in `appAssets()`).
- Without `'wasm-unsafe-eval'` the contour worker fails; the rest draws.
  By the code that is `lib/cog-contour-worker.ts` only (it imports the COG
  reader, whose decoders are WebAssembly). MapLibre's workers,
  maplibre-contour and the computed modes are plain JavaScript; LERC tiles
  and sql.js (GeoPackage) also need it. Not re-run to confirm which contour
  path failed.
- Declared hosts (2026-11-20): `build.mjs` collects every https host of the
  app's built-in lists into `origins` of `generated/library.json` (82), and
  the resource declares them with `APP_EXTRA_ORIGINS` (89 in all). Claude
  reads the list when the connector is added: re-add it after a change.
  Whether Claude caps the length of the list is not known.
- Not yet seen in Claude itself: whether its policy lets the site's scripts
  load is the open question.

## Docker image (2026-11-20)

`docker build -f mcp/Dockerfile -t terrain-viewer-mcp .` from the root works
(1.6 GB), with `mcp/Dockerfile.dockerignore` as an allowlist (no root
`.dockerignore`, or `node_modules` goes into the build context).
`mcp/docker-compose.yml` is the Portainer stack (`MCP_HOST`, `MCP_PORT`,
pictures on a volume at `/data/pictures`, owned by `node`). Jonathan: an
Iconem server through Portainer, which one not chosen yet. On his laptop
Docker Desktop can sit frozen (CLI hangs, WSL distro stopped): kill its
processes and start it again.

## App in the view works in Claude (2026-11-21)

Jonathan saw "App here" run in Claude through the tunnel connector (page
origin `<hash>.claudemcpcontent.com`, style and script loaded). The view now
has two displays only: the app (button "Interactive map", default; framed
where the host allows) and the exact picture (fallback when the script is
refused or no canvas after 12 s). The page's own MapLibre map is gone, with
the `maplibre-gl` dependency and `map`/`noMap` in the tool result.
Two causes of the broken look he reported (geocoder layout, button
backgrounds, minimap): the view's unlayered `button {}` rule beat the app's
layered Tailwind utilities, and only `./assets/` stylesheets were loaded,
not the ones `index.html` takes from unpkg (maplibre-gl, the geocoder) and
Google Fonts. In `host-test.mjs` with wasm allowed the contour worker still
fails: the blocked thing is `eval` (script-src), so the earlier "contours
need WebAssembly" was wrong. The page changes its own address (the app's
URL state): `liveUrl()` turns it into the link "Open in the browser" opens.
Claude Desktop's local `terrain-viewer` entry was put back on 2026-11-21.

## Contours in the view fixed (2026-12-26)

The contour failure noted above was neither WebAssembly nor only `eval`: the
worker could not fetch the page's blob: script at all in a frame without an
origin. The script is now a built file imported by address, see
[[contour-worker]]. Checked in `host-test.mjs` (`HOST_ARGS`, `TV_BASE_URL` on
a local build): contours draw, MapLibre's four workers and the four compute
workers start, no worker error. The `wasm-eval` report still shows without
`HOST_WASM` (LERC, the COG reader); it breaks nothing in a view of tile
datasets.

## Marks, areas, features, and a server ready for a public host (2026-12-31)

Branch `feat/mcp-mark-find`. Fifteen tools: plus `mark_on_map`,
`find_areas`, `terrain_features` (mounds, contours: the item listed as not
done). Version 0.4.0. Docs: features/mcp-server ("Marks, areas and features",
"Hosting").

- **How marks reach the app.** `drawingUrl` takes an http(s) address, one
  layer each. The app's host (GitHub Pages) answers a link of 8,000
  characters and refuses 12,000 with a 414 (measured): links stay under
  7,900. `mcp/marks.mjs`: the GeoJSON deflated in the address of the
  server's own `/marks/<name>.geojson?d=` (stateless, about 20 KB of
  GeoJSON), a file kept thirty days beyond (`?id=`), and for stdio a
  placeholder address (`marks.terrain-viewer.invalid`) that only the server
  and the view answer, with a `data:…;enc=deflate;base64,` address in the
  link for the browser.
- **The view never fetches the marks**: `view.html` wraps `fetch` and
  answers the marks' address from the tool result (`marksUrl`, `geojson`).
  The screenshot does the same through `answers` of `withSettledPage`
  (Playwright `page.route`); a view with marks always goes to the browser
  engine, never the direct one, and waits 1.5 s more (the drawing is added
  after the maps are idle).
- **App changes the marks need** (in the build after 2026-12-31; the live
  app before it draws the marks in its palette, without labels):
  `lib/drawing-labels.ts` + `DrawingLabelsLayer` (a `label` property as
  text), a new layer coloured by the `color` its features share,
  `data:` GeoJSON addresses in `lib/remote-vector.ts`, and `singleRing` in
  `lib/drawing-normalize.ts`.
- **Terra Draw refuses a polygon with a hole** ("Feature has holes") and the
  import dropped such features without a word: the three largest areas of
  the first test were missing. `singleRing` joins each hole to the outline
  by a cut. Also: `text-variable-anchor` takes no data expression (the label
  layer added nothing until it was split in two layers).
- **find_areas**: values from `valuesOf` (the engine, so the packages'
  kernels), thresholded, grouped by 4 neighbours, outlines traced on pixel
  corners with a right turn at a pinch (rings never cross), Douglas-Peucker
  at one pixel. Limits: 1,024 px a side, 64 source tiles a criterion (an
  estimate made before any fetch, not a count), 4 criteria, 200 polygons,
  60 s. Test fixture: `mcp/fixtures/flat-patch.mjs` (a 20° plane with a
  flat square of 500 m, tiles recorded, served through `setTileFetcher`
  from a made-up https address: a source must be https). Known answer
  219,490 m² of 250,000: the edge pixels see the step.
- **Remote use**: `createMcpHandler` is stateless by default and takes
  `maxRequestBodySize`. Added in `server.mjs`: CORS, `/healthz`, a per-client
  token bucket, 411 without a length, timeouts, a ceiling on calls at once,
  refusal of private addresses when `TV_ALLOWED_HOSTS` is set (DNS checked
  at call time only), logs of tool, duration and outcome. Every tool is
  wrapped by overriding `server.registerTool` in `makeServer`
  (`registerAppTool` calls it). `mcp/test-http.mjs` checks all of it.
- **Docker**: two targets, `mcp-slim` (no browser, 647 MB, ran in 512 MB
  using 355 MB) and `mcp` (FROM slim, plus Chromium). The workflow
  publishes `:slim` too. Docker Desktop was stopped; the agent started it,
  built the slim image only (disk), removed image and cache, stopped it.
  The full image and the tile service's were not rebuilt; the compose file
  was validated with `docker compose config`.
- **Hosting**: recommendation Fly.io with the slim image (`mcp/fly.toml`),
  or the Iconem Portainer stack. Jonathan does the account, the deploy and
  the directory submission.

Left: deploy; try the three tools in Claude itself; the MCP inspector
against the public address; push the three pictures of `.cache/mcp-shots/`
with `pnpm docs:media:push` and show them on the docs page; iso-line and
plane slicer as GeoJSON; contour lines joined across tiles.
