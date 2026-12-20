// Builds one of the packages for publishing: ES modules and .d.ts in dist/,
// with the TypeScript the repository already has (no bundler).
//   pnpm --filter @iconem/dem-core build      (or: node ../build-package.mjs, from the package)
// The sources import each other with a ".ts" extension, which tsc rewrites
// to ".js" (rewriteRelativeImportExtensions). What it does not rewrite is the
// worker's address, `new URL("./worker.ts", import.meta.url)`: done here.
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const pkg = process.cwd()
rmSync(join(pkg, "dist"), { recursive: true, force: true })
// The repository's TypeScript (the root's), whatever the package's own folder holds.
const tsc = createRequire(join(pkg, "../../package.json")).resolve("typescript/bin/tsc")
const built = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: pkg, stdio: "inherit" })
if (built.status !== 0) process.exit(built.status ?? 1)

let files = 0, bytes = 0, rewritten = 0
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) { walk(path); continue }
    files++
    if (name.endsWith(".js")) {
      const text = readFileSync(path, "utf8")
      const fixed = text.replace(/new URL\("(\.\.?\/[^"]+)\.ts", import\.meta\.url\)/g, (_m, p) => { rewritten++; return `new URL("${p}.js", import.meta.url)` })
      if (fixed !== text) writeFileSync(path, fixed)
      if (/from "\.\.?\/[^"]+\.ts"/.test(fixed)) { console.error(`${path}: a .ts import was left in`); process.exit(1) }
    }
    bytes += statSync(path).size
  }
}
walk(join(pkg, "dist"))
console.log(`dist: ${files} files, ${(bytes / 1024).toFixed(0)} KB${rewritten ? `, ${rewritten} worker address rewritten` : ""}`)
