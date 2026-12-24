import { runGame } from "@gse/runtime";

await runGame({
  json: import.meta.glob("../{levels,objects,fighters,sheets,fx}/**/*.json", { eager: true, import: "default" }),
  assets: import.meta.glob("../assets/**/*.{png,jpg,wav,ogg,mp3}", { eager: true, query: "?url", import: "default" }),
  scripts: import.meta.glob("../code/**/*.gse", { eager: true, import: "default" }),
  start: "arena",
  players: Number(new URLSearchParams(location.search).get("players")) || 2,
  // Tab lets players paint and place; only objects marked placeable.
  maker: true,
  hot: import.meta.hot,
});
