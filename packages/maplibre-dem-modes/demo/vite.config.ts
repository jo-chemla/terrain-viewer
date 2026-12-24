// The demo pages: `pnpm --filter @iconem/maplibre-dem-modes demo` serves
// them, `demo:build` writes them as static files in demo/dist.
import { defineConfig } from "vite"
import { resolve } from "node:path"

const page = (name: string) => resolve(import.meta.dirname, `${name}.html`)

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  server: { port: 5190 },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { input: { index: page("index"), relief: page("relief"), analysis: page("analysis"), lighting: page("lighting"), gpu: page("gpu"), vectors: page("vectors"), hydrology: page("hydrology"), difference: page("difference") } },
  },
  worker: { format: "es" },
})
