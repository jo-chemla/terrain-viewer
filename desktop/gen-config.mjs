// Writes electrobun.config.ts from the app's Vite build: Electrobun's
// `build.copy` maps files one by one into the bundle's views/ folder, and a
// Vite dist has a few hundred, so the list is generated rather than kept by
// hand. Run after `pnpm build` at the repo root; `hutch electrobun build`
// then packages dist/ as views://app/.
import { readdirSync, statSync, writeFileSync, existsSync } from "node:fs"
import { join, relative, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, "..", "dist")
if (!existsSync(join(dist, "index.html"))) {
  console.error("desktop/gen-config.mjs: no ../dist/index.html, run `pnpm build` at the repo root first")
  process.exit(1)
}
const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else files.push(relative(dist, p).split("\\").join("/"))
  }
}
walk(dist)
// The docs site rides along when its static export has been merged into
// dist/docs (what the Pages deploy does: `pnpm run docs:build` then
// `cp -r docs/out/. dist/docs/`), so the sidebar's Documentation button
// resolves to views://app/docs/ offline. Without it, dist/docs holds only the
// changelog screenshots, which are left out.
// `--docs=bundled` requires the export, `--docs=online` leaves it out and
// ships a one-page stand-in (online-docs/index.html) that opens the website,
// `--docs=auto` (default) bundles it when present.
const docsArg = (process.argv.find((a) => a.startsWith("--docs=")) ?? "--docs=auto").slice("--docs=".length)
const docsExported = existsSync(join(dist, "docs", "index.html"))
if (docsArg === "bundled" && !docsExported) {
  console.error("desktop/gen-config.mjs: --docs=bundled but no ../dist/docs/index.html (run `pnpm run docs:build` and copy docs/out into dist/docs)")
  process.exit(1)
}
const docsBundled = docsArg === "bundled" || (docsArg === "auto" && docsExported)
// The light build drops the docs export except the Data layers picker's
// thumbnails (docs/screenshots/thumbs, under a megabyte): the picker is
// part of the app. Its full-size pictures and the changelog's figures
// load from the website instead (lib/online-asset-fallback.ts).
// Files the app only reads from the website, by absolute address, in the
// bundles too: INFOMAR's survey grids (lib/custom-sources.json points at
// https://terrain-viewer.iconem.com/bathymetry/infomar-wrecks.pmtiles; 43 MB
// on 2026-12-16 and growing), and the heights we host (hosted-terrain/). desktop.yml does not even download them
// (DATASETS_SKIP); a local dist/ may hold them.
// OpenCities' landmark models (landmarks/opencities.bin, 29 MB, with its list)
// are in the full build only, so its landmarks work offline: the pack is read
// a slice at a time, which views:// cannot do (a file is served whole, from
// memory), so the main process serves it from a local port (src/bun/index.ts,
// serveLandmarks). It would nearly double the light installer, which leaves it
// out: lib/landmark-sources.ts then reads both files from the website.
// `--landmarks=required` (ci-bundle.sh, full build) refuses a dist/ without them.
const landmarkPack = ["landmarks/opencities.bin", "landmarks/opencities.json"].every((f) => existsSync(join(dist, f)))
if (docsBundled && !landmarkPack && process.argv.includes("--landmarks=required")) {
  console.error("desktop/gen-config.mjs: --landmarks=required but no ../dist/landmarks/opencities.bin and .json (build without public/landmarks in DATASETS_SKIP)")
  process.exit(1)
}
const landmarksBundled = docsBundled && landmarkPack
const WEB_ONLY = ["bathymetry/", "hosted-terrain/", ...(landmarksBundled ? [] : ["landmarks/"])]
const kept = files.filter((f) => !WEB_ONLY.some((d) => f.startsWith(d))).filter((f) => docsBundled || !f.startsWith("docs/") || f.startsWith("docs/screenshots/thumbs/"))
// The app version is the build day as YYYY.M.D (a valid three-part version
// for the installers; the updater compares bundle hashes, not versions), so
// the installed app reports the same day the About section shows.
// BUILD_VERSION overrides it.
const today = new Date()
const version = process.env.BUILD_VERSION ?? `${today.getUTCFullYear()}.${today.getUTCMonth() + 1}.${today.getUTCDate()}`

// The two variants are two apps to the installer and the updater: the full
// build (docs bundled) is "com.iconem.terrain-viewer", the light build has
// its own identifier and installs beside it. Each updates itself from its
// own rolling GitHub Release: Electrobun names the feed after the channel
// (stable-<platform>-update.json and the .tar.zst), so the two builds
// cannot share one release without overwriting each other's feed;
// desktop.yml uploads the full build's feed to desktop-latest and the
// light build's to desktop-latest-light, and a light install never updates
// itself into the 220 MB one.
const identifier = docsBundled ? "com.iconem.terrain-viewer" : "com.iconem.terrain-viewer-light"
const release = `
  release: {
    baseUrl: ${JSON.stringify(`https://github.com/Iconem/terrain-viewer/releases/download/${docsBundled ? "desktop-latest" : "desktop-latest-light"}`)},
    generatePatch: false,
  },`
const copy = Object.fromEntries(kept.map((f) => [`../dist/${f}`, `views/app/${f}`]))
if (!docsBundled) copy["online-docs/index.html"] = "views/app/docs/index.html"
// The local tile service (Settings > Tile service, Service (desktop app),
// src/bun/tile-service.ts): Node, the service and its node_modules for this
// platform, staged in tile-service/ by ci-bundle.sh
// (`python ../qgis-plugin/make_zip.py --server-dir <platform> tile-service`),
// shipped as Resources/app/tile-service/. Without it the build still works
// and the setting says the service is missing; `--tile-service=required`
// (ci-bundle.sh) refuses that.
const tileServiceDir = join(here, "tile-service")
const tileServiceArg = (process.argv.find((a) => a.startsWith("--tile-service=")) ?? "--tile-service=auto").slice("--tile-service=".length)
let tileServiceFiles = 0
if (existsSync(join(tileServiceDir, "server.mjs"))) {
  const walkTs = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walkTs(p)
      else { const rel = relative(here, p).split("\\").join("/"); copy[rel] = rel; tileServiceFiles++ }
    }
  }
  walkTs(tileServiceDir)
} else if (tileServiceArg === "required") {
  console.error("desktop/gen-config.mjs: --tile-service=required but no tile-service/server.mjs (python ../qgis-plugin/make_zip.py --server-dir <platform> tile-service)")
  process.exit(1)
}
const out = `// Generated by gen-config.mjs from ../dist: do not edit, rerun the generator.
import type { ElectrobunConfig } from "electrobun";

export default {
  app: {
    // The light build gets its own name too: the installer names the
    // Desktop and Start menu shortcuts after it, so two builds with the
    // same name overwrote each other's shortcut (and an uninstall removed
    // the other's).
    name: ${JSON.stringify(docsBundled ? "Terrain Viewer" : "Terrain Viewer Light")},
    identifier: ${JSON.stringify(identifier)},
    version: ${JSON.stringify(version)},
  },${release}
  build: {
    mainProcess: "cottontail",
    cottontail: {
      entrypoint: "src/bun/index.ts",
      // bun:ffi for the Windows title-bar icon (src/bun/index.ts).
      capabilities: ["ffi"],
    },
    // No bundled view entrypoint: the UI is the Vite build copied below.
    views: {},
    copy: ${JSON.stringify(copy, null, 6).replace(/\n\}$/, "\n    }")},
    // icons/: the app favicon (public/favicon.svg) rasterised - .ico for the
    // installer, shortcut and taskbar, .iconset for the .app, .png for the
    // Linux desktop entry.
    mac: { bundleCEF: false, codesign: false, notarize: false, icons: "icons/icon.iconset" },
    linux: { bundleCEF: false, icon: "icons/icon.png" },
    win: { bundleCEF: false, icon: "icons/icon.ico" },
  },
} satisfies ElectrobunConfig;
`
writeFileSync(join(here, "electrobun.config.ts"), out)
console.log(`desktop/electrobun.config.ts: ${kept.length} files from dist/${docsBundled ? " (docs bundled)" : " (docs online: stand-in page)"}, ${tileServiceFiles ? `${tileServiceFiles} files of the tile service` : "no tile service"}, ${landmarksBundled ? "OpenCities' landmark models inside" : "landmark models from the website"}`)
