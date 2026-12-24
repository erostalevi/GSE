import { defineConfig } from "vite";

export default defineConfig({
  root: import.meta.dirname,
  // Everything is served by Studio itself; nothing comes from the network.
  build: { outDir: "../ui", emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 1200 },
});
