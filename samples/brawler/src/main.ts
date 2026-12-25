import { createNetClient } from "@gse/net";
import { embedded, nativeConfig, runGame, type Output } from "@gse/runtime";
import { files } from "../shared/files.ts";
import { rules } from "../shared/rules.ts";

const query = new URLSearchParams(embedded() ? "" : location.search);

/** `?online` plays a quick match, `?online=create` makes a room, `?online=CODE` joins one. */
async function online(wanted: string) {
  const client = createNetClient({ game: rules, master: nativeConfig()?.multiplayer?.master ?? "http://127.0.0.1:20090" });
  await client.start();
  const room = wanted === "create" ? await client.createRoom() : wanted ? await client.joinRoom(wanted) : await client.quickMatch();
  document.title = `${document.title.split(" · ")[0]} · room ${room.code}`;
  let lost = false;
  room.on((event) => void (lost ||= event === "lost"));
  const listeners = new Set<(output: Output) => void>();
  room.onEvent(({ data }) => listeners.forEach((l) => l(data as Output)));
  return {
    world: () => room.state?.world ?? null,
    send: (input: Parameters<typeof room.send>[0]) => room.send(input),
    onOutput: (listener: (output: Output) => void) => void listeners.add(listener),
    seat: () => room.state?.seats[room.playerId],
    status: () =>
      lost ? "Connection lost · reload to try again"
        : room.players.length < rules.maxPlayers ? `Room ${room.code} · waiting for an opponent`
          : `Room ${room.code} · ${room.ping} ms`,
  };
}

/** Online choices, as plain buttons over the game. */
function menu() {
  const bar = document.body.appendChild(document.createElement("div"));
  bar.style.cssText = "position:fixed;right:10px;top:8px;display:flex;gap:6px;font:13px sans-serif";
  const button = (label: string, action: () => void) => {
    const element = bar.appendChild(document.createElement("button"));
    element.textContent = label;
    element.addEventListener("click", action);
  };
  button("Quick match", () => (location.search = "?online"));
  button("New room", () => (location.search = "?online=create"));
  const code = bar.appendChild(document.createElement("input"));
  code.placeholder = "Room code";
  code.setAttribute("aria-label", "Room code");
  code.size = 12;
  button("Join", () => code.value.trim() && (location.search = `?online=${encodeURIComponent(code.value.trim())}`));
}

let remote: Awaited<ReturnType<typeof online>> | undefined;
if (query.has("online")) {
  try {
    remote = await online(query.get("online")!);
  } catch (error) {
    document.body.style.cssText += "flex-direction:column;gap:12px;color:#e8e8f0;font:14px sans-serif";
    document.body.textContent = `Could not play online: ${(error as Error).message}. Are the master and game servers running?`;
    const back = document.body.appendChild(document.createElement("button"));
    back.textContent = "Back to local play";
    back.addEventListener("click", () => (location.search = ""));
    throw error;
  }
}

await runGame({
  ...files,
  assets: import.meta.glob("../assets/**/*.{png,jpg,wav,ogg,mp3}", { eager: true, query: "?url", import: "default" }),
  players: Number(query.get("players")) || 2,
  // Zooms in a little when the fighters are close.
  camera: { maxZoom: 1.4 },
  // Tab lets players paint and place; only objects marked placeable.
  maker: !remote,
  remote,
  hot: import.meta.hot,
});

// Not inside the Studio's Play view, where the page is framed and no servers run.
if (!remote && !embedded() && window.parent === window) menu();
