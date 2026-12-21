// The demo pages: `pnpm --filter @iconem/maplibre-dem-formats demo` serves
// them, `demo:build` writes them as static files in demo/dist.
import { defineConfig } from "vite"
import { resolve } from "node:path"

const page = (name: string) => resolve(import.meta.dirname, `${name}.html`)

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  server: { port: 5191 },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "esnext",
    rollupOptions: { input: { index: page("index"), geotiff: page("geotiff"), lerc: page("lerc"), "quantized-mesh": page("quantized-mesh"), vrt: page("vrt") } },
  },
  worker: { format: "es" },
})
