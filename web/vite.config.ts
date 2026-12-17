import { defineConfig } from "vite"

// The Rust API serves the built portal on the same origin (WEB_DIR); in development
// Vite proxies /api to it.
export default defineConfig({
  server: { port: 5180, proxy: { "/api": "http://127.0.0.1:8790" } },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
})
