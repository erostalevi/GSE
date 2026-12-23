// Bundles the spike page as a real app, runs it and prints what the webview allowed.
// Usage: npm run build && node spike/run.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const gse = join(here, "../packages/cli/bin/gse.js");
const work = mkdtempSync(join(tmpdir(), "gse-spike-"));
const id = "cl.gse.spike";
const PORT = 20777;

// A WebSocket server that greets and nothing else, so no dependency is needed.
const server = createServer().on("upgrade", (request, socket) => {
  const accept = createHash("sha1")
    .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.write(Buffer.from([0x81, 2, 0x6f, 0x6b]));
  socket.on("error", () => {});
});
await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));

const data = process.platform === "win32"
  ? join(process.env.APPDATA, "gse", id)
  : join(homedir(), "Library/Application Support/gse", id);

try {
  execFileSync(process.execPath, [gse, "new", "spike", "--yes", "--id", id, "--language", "js", "--no-git",
    "--capabilities", process.env.SPIKE_CAPS ?? "storage,network,gamepad,fullscreen"], { cwd: work, stdio: "inherit" });
  const project = join(work, "spike");
  const manifestPath = join(project, "manifest.gse.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.app.network = [`ws://127.0.0.1:${PORT}`];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  writeFileSync(join(project, "src/main.js"), readFileSync(join(here, "page.js"), "utf8").replace("__PORT__", PORT));

  // 0.1 s of silence, copied as is into the build.
  const wav = Buffer.alloc(844);
  wav.write("RIFF", 0); wav.writeUInt32LE(836, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(800, 40);
  execFileSync(process.execPath, ["-e", "require('fs').mkdirSync('public')"], { cwd: project });
  writeFileSync(join(project, "public/silence.wav"), wav);

  execFileSync(process.execPath, [gse, "bundle"], { cwd: project, stdio: "inherit" });
  const [release] = readdirSync(join(project, "release"));
  const output = join(project, "release", release);
  const app = readdirSync(output).find((f) => f.endsWith(".app") || f.endsWith(".exe"));
  const binary = app.endsWith(".app") ? join(output, app, "Contents/MacOS/spike") : join(output, app);

  rmSync(data, { recursive: true, force: true });
  // Asynchronous, so the WebSocket server above can answer while the app runs.
  // On macOS, "open" launches the app as a double click would, so its window comes to the front.
  const child = app.endsWith(".app")
    ? spawn("open", ["-W", "-n", join(output, app)], { stdio: "inherit" })
    : spawn(binary, [], { stdio: "inherit" });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => (child.kill(), resolve("timeout")), 60_000);
    child.on("exit", (status) => (clearTimeout(timer), resolve(status)));
  });
  console.log(`app exited: ${code}`);
  const stored = JSON.parse(readFileSync(join(data, "storage.json"), "utf8"));
  console.log(JSON.stringify(JSON.parse(stored.spike), null, 2));
} finally {
  server.closeAllConnections?.();
  server.close();
  rmSync(work, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
  process.exit();
}
