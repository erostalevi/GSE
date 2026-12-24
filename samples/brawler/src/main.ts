import { createNetClient } from "@gse/net";
import { nativeConfig, runGame, type Output } from "@gse/runtime";
import { files } from "../shared/files.ts";
import { rules } from "../shared/rules.ts";

const query = new URLSearchParams(location.search);

/** `?online` plays a quick match, `?online=create` makes a room, `?online=CODE` joins one. */
async function online(wanted: string) {
  const client = createNetClient({ game: rules, master: nativeConfig()?.multiplayer?.master ?? "http://127.0.0.1:20090" });
  await client.start();
  const room = wanted === "create" ? await client.createRoom() : wanted ? await client.joinRoom(wanted) : await client.quickMatch();
  document.title = `GSE Brawler · room ${room.code}`;
  const listeners = new Set<(output: Output) => void>();
  room.onEvent(({ data }) => listeners.forEach((l) => l(data as Output)));
  return {
    world: () => room.state?.world ?? null,
    send: (input: Parameters<typeof room.send>[0]) => room.send(input),
    onOutput: (listener: (output: Output) => void) => void listeners.add(listener),
  };
}

let remote: Awaited<ReturnType<typeof online>> | undefined;
if (query.has("online")) {
  try {
    remote = await online(query.get("online")!);
  } catch (error) {
    document.body.textContent = `Could not play online: ${(error as Error).message}. Are the master and game servers running?`;
    document.body.style.color = "#e8e8f0";
    throw error;
  }
}

await runGame({
  ...files,
  assets: import.meta.glob("../assets/**/*.{png,jpg,wav,ogg,mp3}", { eager: true, query: "?url", import: "default" }),
  players: Number(query.get("players")) || 2,
  // Tab lets players paint and place; only objects marked placeable.
  maker: !remote,
  remote,
  hot: import.meta.hot,
});

if (!remote) {
  const link = document.body.appendChild(document.createElement("a"));
  link.href = "?online";
  link.textContent = "Play online";
  link.style.cssText = "position:fixed;right:10px;top:8px;color:#a3a3b8;font:13px sans-serif";
}
