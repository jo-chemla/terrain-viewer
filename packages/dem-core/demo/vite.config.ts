// The demo page: `pnpm --filter @iconem/dem-core demo` serves it,
// `demo:build` writes it as static files in demo/dist.
import { defineConfig } from "vite"

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  server: { port: 5191 },
  build: { outDir: "dist", emptyOutDir: true },
  worker: { format: "es" },
})
