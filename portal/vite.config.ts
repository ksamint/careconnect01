import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// `vite build` → dist/ (static site for nginx).
// `vite build --mode artifact` → dist-artifact/index.html, one self-contained
// page (scripts, styles and 3D models inlined) for publishing as an artifact.
export default defineConfig(({ mode }) =>
  mode === "artifact"
    ? { plugins: [viteSingleFile()], build: { outDir: "dist-artifact", chunkSizeWarningLimit: 4096 } }
    : { build: { outDir: "dist", chunkSizeWarningLimit: 4096 } },
);
