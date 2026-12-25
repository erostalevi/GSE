import { readFileSync } from "node:fs";
import gse from "@gse/compile/vite";
import { defineConfig } from "vite";

const manifest = JSON.parse(readFileSync("manifest.gse.json", "utf8"));

export default defineConfig({
  plugins: [gse()],
  // The built game is loaded from inside the app, so paths must be relative.
  base: "./",
  // Local only: the development server is never exposed to the network.
  server: { host: "127.0.0.1", port: manifest.app.port, strictPort: true },
  build: { outDir: manifest.build?.outDir ?? "dist", assetsInlineLimit: 0 },
});
