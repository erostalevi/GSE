import { runGame } from "@gse/runtime";
import { files } from "../shared/files.ts";

await runGame({
  ...files,
  assets: import.meta.glob("../assets/**/*.{png,jpg,wav,ogg,mp3}", { eager: true, query: "?url", import: "default" }),
  // Development controls only while code can be reloaded.
  hot: import.meta.hot,
});
