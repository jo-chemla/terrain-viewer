// `open-slide dev` with one addition: the docs' screenshots, which the
// decks show by URL (assets/shots.ts), proxied from the docs dev server
// (port 3100 in the main checkout, or DOCS_PORT). open-slide builds its Vite config itself
// (configFile: false, no proxy option), so this reuses that config through
// its public entry and adds the proxy. Port and base come from
// open-slide.config.ts as before. vite is a devDependency here so that this
// resolves the same vite 8 open-slide runs on (not the app's vite 7 up the
// tree, whose plugins fail in rolldown with "Missing field `moduleType`").
import { createServer, mergeConfig } from "vite"
import { createViteConfig } from "@open-slide/core/vite"
import { devPorts } from "../../scripts/dev-ports.mjs"

// The ports of this checkout (scripts/dev-ports.mjs): the docs server's 3100
// and open-slide's own 3200 in the main checkout, others in a git worktree,
// where those are the main checkout's servers (the app proxies to these).
const ports = devPorts()
const docsPort = ports.docs
const base = await createViteConfig({ userCwd: process.cwd(), mode: "serve" })
const server = await createServer(mergeConfig(base, {
  server: {
    ...(ports.offset ? { port: ports.slides } : {}),
    proxy: {
      "/docs/screenshots/": { target: `http://localhost:${docsPort}`, changeOrigin: true },
    },
  },
}))
await server.listen()
server.printUrls()
console.log(`  /docs/screenshots/ -> http://localhost:${docsPort} (the docs dev server; DOCS_PORT to change)`)
if (process.stdin.isTTY) server.bindCLIShortcuts({ print: true })
