import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// `vite build` → dist/ (static site for nginx).
// `vite build --mode artifact` → dist-artifact/index.html, one self-contained
// page (scripts, styles and 3D models inlined) for publishing as an artifact.
// cssMinify is off: lightningcss reorders `font-variant-numeric` before the
// `font` shorthand, which resets it (atelier numerals turn old-style).
const build = { chunkSizeWarningLimit: 4096, cssMinify: false };

export default defineConfig(({ mode }) =>
  mode === "artifact"
    ? { plugins: [viteSingleFile()], build: { ...build, outDir: "dist-artifact" } }
    : { build: { ...build, outDir: "dist" } },
);
