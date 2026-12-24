# Terrain Viewer MCP server

Lets an assistant (Claude, ChatGPT, any MCP client) answer "show me the
relief of this place" in plain language: it finds the place, picks the data
and the modes, and shows the view in the conversation.

| Tool | What it does |
|---|---|
| `open_view` | A place and modes, shown in the conversation by hosts that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps), with the link |
| `compare_sources` | One place twice: two terrain datasets or the imagery of two dates |
| `geocode` | A place name to coordinates (OpenStreetMap Nominatim) |
| `datasets_covering` | The library's terrain datasets covering a point, finest first, and the imagery catalogs that have something there |
| `catalog_items` | Dated imagery and old maps for an area, from the catalogs the app's timeline reads |
| `imagery_dates` | Capture dates of the built-in dated imagery at a place: Esri Wayback, Google Earth historical, EOX Sentinel-2, Bing, the national historical series, and the dated STAC catalogs (OpenAerialMap, Maxar, Vantor, NOAA, Planetary Computer's Sentinel-2) |
| `search_stac` | Items of any STAC API or static catalog over an area |
| `elevation` | Heights of points or a profile along a line, on one or several datasets of any type the app reads (tile pyramid, COG, VRT, WMS, LERC, quantized mesh, difference) |
| `export_geotiff` | The elevation of a box as a Float32 GeoTIFF (EPSG:3857) |
| `box_statistics` | The numbers of one mode over a box (mean, percentiles, histogram, share above or below thresholds), from the tile service's `/bbox/.../stats.json` |
| `screenshot` | A picture of a view, for the model to look at: computed in Node by the tile service's direct engine when the view is flat (2D, north up, one map), rendered in a headless Chrome otherwise |

## Modes

`open_view`, `compare_sources` and `screenshot` take `modes`: the names of `MODE_NAMES` in `../tile-server/url.mjs`, each switching on the app's URL parameters for it.

| Group | Modes |
|---|---|
| Elevation | `hillshade`, `colorRelief`, `contours`, `isoline`, `planeSlicer`, `graticules` |
| Terrain analysis | `slope`, `aspect`, `curvature`, `tpi`, `tri`, `roughness`, `shapeIndex`, `blobness`, `eigenRatio`, `orientation` |
| Relief visualization | `lrm`, `svf`, `openness`, `localDominance`, `ndsm` (with `params.ndsmSubtrahend`), `rem` |
| Lighting | `phong`, `matcap`, `shadows`, `buildingShadows` |
| Other | `basemap`, `moundDetector` (beta) |

A mode's settings go in `params`, under the app's URL names (`svfRadius`, `opennessMode`, `curvatureMode`, `lrmRadius`, `slopeColorRamp`, ...): the [URL API](https://terrain-viewer.iconem.com/docs/dev/url-api) lists them. The server's instructions and the description of `modes` name every mode; `test.mjs` fails when one is missing.

The kernels behind these modes are the workspace packages (`../packages/`, [Protocols as npm Packages](../docs/content/docs/dev/protocol-packages.mdx)). The server does not import them: it reaches them through the tile service's bundle of the app's code (`../tile-server/generated/`). What the packages have and the app's URL does not, so no tool can ask for it: sixteen directions for the sky-view factor and openness, the GPU paths (a browser setting, not a parameter), and the normal map as a mode of its own.

A standalone pnpm root, like `video/`: it is not part of the root install.
It renders and reads elevation with the tile service's engine
(`../tile-server/`, its own pnpm root), whose build step reads the app's
code, so both that install and the root install must exist.

```bash
pnpm install             # at the repository root, once
cd tile-server && pnpm install && cd ..
cd mcp && pnpm install
pnpm test                # builds, then runs every tool over stdio (network; NO_SCREENSHOT=1 skips the picture)
pnpm start               # Streamable HTTP on http://localhost:3300/mcp
node server.mjs --stdio  # stdio, for a desktop client (run `pnpm build` first)
pnpm host                # a stand-in host on http://localhost:3301/ (HOST_FRAMES=allow|deny, HOST_VIEW=exact)
```

Environment: `TV_BASE_URL` (default `https://terrain-viewer.iconem.com/`),
`PORT` (3300), `CHROME_PATH` (a Chromium; the installed Chrome when unset),
`TV_SOFTWARE_GL=1` (no GPU), `TV_ALLOWED_HOSTS` (public host names accepted
in the Host header), `TV_PUBLIC_URL` (the public address, for the download
links of `export_geotiff`).

## Use it in a client

Claude Desktop (`claude_desktop_config.json`, then restart the app):

```json
{ "mcpServers": { "terrain-viewer": { "command": "node", "args": ["C:/Dev/Iconem/terrain-viewer/mcp/server.mjs", "--stdio"] } } }
```

Claude Code: `claude mcp add terrain-viewer -- node /absolute/path/to/mcp/server.mjs --stdio`

claude.ai and ChatGPT reach a connector by URL: they need the HTTP endpoint
on a public HTTPS address (`Dockerfile`, or for a test
`npx cloudflared tunnel --url http://localhost:3300 --http-host-header localhost`),
added as a custom connector.

## What shows in the conversation

`view.html` has two displays, with a button for each:

| Display | What it is | When it is the default |
|---|---|---|
| Interactive map | The app itself, embed layout. Run by the page (the app's script and stylesheets loaded from its address, which the resource declares), or framed where the host says the origin may be framed | Always, when the app can run |
| Exact picture | The `screenshot` tool, called by the page: a few seconds | The app's script is refused, or no map canvas after 12 s |

The page's own CSS names only its own elements (`#bar button`, `#wrap >
iframe`): the app runs in the same document, and an unlayered `button` rule
beats the app's layered Tailwind utilities. `appAssets()` in `server.mjs`
reads every stylesheet of the deployed `index.html`, the ones from other
hosts included (MapLibre, the geocoder, Google Fonts): without them the map
controls and the search box lose their layout.

Claude frames a website only for some connectors: never for a local server,
for a custom connector only after the user allows the origin and for a
limited set of organizations, for a directory connector only under a
Verified listing ([Embed a website in an MCP App](https://claude.com/docs/connectors/building/mcp-apps/embedded-sites)).
A refused frame paints white and nothing tells the page, hence the two other
displays. For Claude to frame the site under a remote connector the site
must also allow it (`ui.domain` on the resource, `frame-ancestors` for that
sandbox host and `https://claude.ai`); GitHub Pages sends no
`frame-ancestors` today, which allows everyone.

The page declares the hosts it reads (`connectDomains`, `resourceDomains`):
the app's address and every https host of the app's built-in lists (terrain
and raster libraries, built-in terrain and basemaps, dated imagery and its
catalogs), collected by `tile-server/build.mjs` into `origins` of
`tile-server/generated/library.json`, plus `APP_EXTRA_ORIGINS` in `server.mjs` for the
ones the scan cannot see. `elevation` and `export_geotiff` read every
source type the app reads (`dem.mjs`), and refuse with the reason the few
they cannot: Mapbox, MapTiler and Cesium ion (a key), STAC and MosaicJSON.

## Files

| File | Role |
|---|---|
| `tools.mjs` | Geocoder, library, catalogs, headless screenshot (the renderer and the direct engine of `../tile-server/`, or the tile service itself with `TV_RENDER_URL`). |
| `data-tools.mjs` | Elevation and profile (tiles read by `../tile-server/dem.mjs`), GeoTIFF writer, imagery dates, STAC search. |
| `server.mjs` | The MCP wiring, the instructions given to the model, the `ui://` resource, `/files/` for exported GeoTIFFs over HTTP. |
| `view.html` | The page the host renders. The MCP Apps client library is inlined at start (about 500 KB). |
| `test.mjs`, `host-test.mjs` | End-to-end test over stdio; a hand-written host for a visual check. |
| `Dockerfile`, `Dockerfile.dockerignore` | The MCP image (Chromium included, software GL, the tile service's engine copied in), and what is sent to the build. Published to `ghcr.io/iconem/terrain-viewer-mcp` by `.github/workflows/docker-publish.yml`. |
| `docker-compose.yml` | The MCP server and the tile service (`../tile-server/Dockerfile`) as one stack for Portainer; the MCP server asks the tile service for its pictures. |

The link builder (`url.mjs`), the renderer (`render.mjs`), the elevation
reader (`dem.mjs`), the direct engine and the app's code bundled for Node
(`build.mjs`, `generated/`) are in `../tile-server/`: see its README.

## Tested, and not

- `pnpm test`: the ten tools over stdio, against the live services; the
  GeoTIFF read back with geotiff.js, and checked with `gdalinfo`; every mode
  of `MODE_NAMES` named in the instructions and in `open_view`'s `modes`.
- Stand-in host in a real browser, frame sandboxed without an origin and a
  strict CSP: handshake, interactive 3D map, picture.
- Claude Desktop, local server (2026-11-19): a plain-language request made
  the model call `open_view` and `screenshot`; the picture display was seen
  by Jonathan. The framed app stays blank there (Claude's rule).
- A render went from about 25 s to about 8 s (the wait was on background
  metadata requests, not on tiles).
- Through a Cloudflare quick tunnel the tools answer over HTTPS.
- The Docker image (2026-11-20, Docker Desktop): `tools/list`, `elevation`
  and `screenshot` over HTTP; a slope view in 3D in 9 s with SwiftShader;
  the picture written to the volume as user `node`.
- The tile service (2026-11-21, locally and in its container): an imagery
  tile equals Esri's own tile of the same z/x/y (mean difference 1.7 of
  255) and joins its neighbour; first tile of a block 7 s with Chrome, 10 s
  in the container, neighbours from the cache; `/render.jpg?bbox=`. The MCP
  image answers `initialize` and `tools/list` over
  `docker run -i ... node server.mjs --stdio`.
- Claude with a custom connector (2026-11-21, Jonathan): the app runs in
  the view. Not tried: the same with the local stdio server, ChatGPT, the
  container on a server.

## Not done: what the tile service would allow

The tile service grew after these tools were written. Three things it answers that no tool exposes yet:

- **A mode's values as a file.** `export_geotiff` writes elevation only. The direct engine also returns a mode's values before the ramp (`/render.tif?modes=slope`: slope, aspect, TPI, TRI, roughness, curvature, shape index, blobness, LRM, nDSM, REM, sky view, openness, local dominance). A `mode` argument on `export_geotiff` would cover it.
- **A mode's value at points.** `elevation` reads heights. The same sampling over `drawViewport(..., format: "tif")` would answer "how steep is it here" or "what is the sky-view factor of this pit" with a number.
- **Vector overlays as data.** Contours, the iso-line and the mound detector's candidates exist as vector tiles (`/terrain-tiles/{z}/{x}/{y}.pbf`). A tool returning the mound candidates of a box as GeoJSON would let a model count and list them.

A statistics tool (minimum, maximum, mean, histogram of a mode over a box) is being added separately.
