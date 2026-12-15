// Writes src/generated/attribution.json, the rows of the Attribution page
// (docs/content/docs/resources/attribution.mdx): every source's credit line,
// licence and conditions, read from the app's own records by
// lib/attribution-list.ts. The module is bundled for Node with esbuild, as
// scripts/test-lib.mjs does for the tests, so the page and the test read the
// same rows. Run before `next dev` / `next build` (docs/package.json) and by
// hand with `pnpm run attribution` (root); the output is tracked in git.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(DOCS, "..");
// esbuild is not a direct dependency: the root's tsx carries it.
const require = createRequire(createRequire(path.join(ROOT, "package.json")).resolve("tsx/package.json"));
const { build } = require("esbuild");

const outfile = path.join(ROOT, ".cache", "docs-attribution", "attribution-list.mjs");
fs.mkdirSync(path.dirname(outfile), { recursive: true });
await build({
  entryPoints: [path.join(ROOT, "lib/attribution-list.ts")], outfile, bundle: true, platform: "node", format: "esm", target: "node20",
  absWorkingDir: ROOT, tsconfig: path.join(ROOT, "tsconfig.json"), logLevel: "error", packages: "bundle",
  define: { "import.meta.env": "{}" },
  loader: { ".gz": "empty", ".png": "empty", ".jpg": "empty", ".svg": "empty", ".css": "empty", ".mdx": "empty", ".wasm": "empty" },
  plugins: [{ name: "vite-suffixes", setup(b) { b.onResolve({ filter: /\?(url|raw)$/ }, (a) => ({ path: a.path, namespace: "empty" })); b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "export default ''", loader: "js" })); } }],
});
const { attributionRows, hasCredit } = await import(pathToFileURL(outfile).href);
const rows = attributionRows();

const out = path.join(DOCS, "src/generated/attribution.json");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
console.log(`attribution.json: ${rows.length} sources, ${rows.filter((r) => !hasCredit(r)).length} without a credit`);
// Some app modules keep a timer.
process.exit(0);
