// The dev servers' ports. The main checkout keeps the fixed ones (app 5173,
// docs 3100, Fumadocs Studio 5180, slides 3200, TanStack devtools event bus
// 42169). A linked git worktree gets ports of its own, derived from its
// name, so `pnpm app` / `pnpm docs` / `pnpm dev` there run beside the main
// checkout's servers with nothing to set: the app's /docs and /docs/slides/
// proxies (vite.config.ts) and the docs and slides servers read the same
// numbers. The event bus, which only the app's own process uses, also moves
// to the next free port when its own is taken (it used to die on
// EADDRINUSE). DOCS_PORT, SLIDES_PORT and DEVTOOLS_EVENT_BUS_PORT still win.
//
//   node scripts/dev-ports.mjs                  the ports of this checkout (JSON)
//   node scripts/dev-ports.mjs exec -- <command...>
//       runs <command> through the shell, {app} {docs} {studio} {slides} {bus}
//       in its arguments replaced by the ports, DOCS_PORT and SLIDES_PORT set
//       (docs/package.json: `next dev -p {docs}`)
import { execSync, spawn } from "child_process"
import net from "net"
import path from "path"
import { fileURLToPath } from "url"

export const MAIN_PORTS = { app: 5173, docs: 3100, studio: 5180, slides: 3200, bus: 42169 }
// Worktree ports: base + offset (1 to 899). Kept clear of the main ports,
// of each other and of the tile server's 3400.
const WORKTREE_BASE = { app: 45000, docs: 46000, studio: 47000, slides: 48000, bus: 44000 }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/** 0 in the main checkout (or outside git), else 1 to 899 from the worktree's
 * git directory (.git/worktrees/<name>, unique per worktree). */
export function worktreeOffset(dir = ROOT) {
  try {
    const [gitDir, common] = execSync("git rev-parse --git-dir --git-common-dir", { cwd: dir, stdio: ["ignore", "pipe", "ignore"] })
      .toString().trim().split(/\r?\n/).map((p) => path.resolve(dir, p))
    if (!gitDir || path.normalize(gitDir).toLowerCase() === path.normalize(common).toLowerCase()) return 0
    let h = 2166136261
    for (const c of path.basename(gitDir)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0
    return 1 + (h % 899)
  } catch {
    return 0
  }
}

const envPort = (name) => {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined
}

/** The ports of this checkout, env overrides applied.
 * @returns {{ app: number, docs: number, studio: number, slides: number, bus: number, offset: number }} */
export function devPorts(dir = ROOT) {
  const offset = worktreeOffset(dir)
  const derived = Object.fromEntries(Object.entries(MAIN_PORTS).map(([k, v]) => [k, offset ? WORKTREE_BASE[k] + offset : v]))
  return {
    ...derived,
    docs: envPort("DOCS_PORT") ?? derived.docs,
    slides: envPort("SLIDES_PORT") ?? derived.slides,
    bus: envPort("DEVTOOLS_EVENT_BUS_PORT") ?? derived.bus,
    offset,
  }
}

/** Whether nothing listens on `port` (checked by binding it, on every interface as the servers do). */
export function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer()
    s.once("error", () => resolve(false))
    s.once("listening", () => s.close(() => resolve(true)))
    s.listen(port)
  })
}

/** `port` when free, else the next free one (up to 50 further). */
export async function freePort(port) {
  for (let p = port; p < port + 50; p++) if (await portFree(p)) return p
  return port
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const [cmd, sep, ...rest] = process.argv.slice(2)
  const ports = devPorts(process.cwd())
  if (cmd === "exec" && sep === "--" && rest.length) {
    const fill = (a) => a.replace(/\{(app|docs|studio|slides|bus)\}/g, (_, k) => String(ports[k]))
    const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)
    if (ports.offset) console.log(`git worktree: ports ${JSON.stringify(ports)} (the main checkout's: ${JSON.stringify(MAIN_PORTS)})`)
    const child = spawn(rest.map(fill).map(quote).join(" "), {
      stdio: "inherit", shell: true, env: { ...process.env, DOCS_PORT: String(ports.docs), SLIDES_PORT: String(ports.slides) },
    })
    child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0))
    for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s))
  } else if (!cmd) {
    console.log(JSON.stringify(ports))
  } else {
    console.error("usage: node scripts/dev-ports.mjs [exec -- <command...>]")
    process.exit(2)
  }
}
