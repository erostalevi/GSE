// Runs inside a bundled GSE app, records what the webview allows, then quits.
const results = {};
const check = async (name, run) => {
  try {
    results[name] = await Promise.race([
      run(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
  } catch (error) {
    results[name] = `ERROR ${error.name}: ${error.message}`;
  }
};
const bridge = window.__GSE__;
const tone = () => {
  // One tenth of a second of silence as a WAV file.
  const data = new DataView(new ArrayBuffer(844));
  const text = (at, s) => [...s].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); data.setUint32(4, 836, true); text(8, "WAVEfmt "); data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, 8000, true);
  data.setUint32(28, 8000, true); data.setUint16(32, 1, true); data.setUint16(34, 8, true);
  text(36, "data"); data.setUint32(40, 800, true);
  return URL.createObjectURL(new Blob([data], { type: "audio/wav" }));
};

await check("origin", () => location.origin);
await check("secureContext", () => isSecureContext);
await check("mediaDevices", () => Boolean(navigator.mediaDevices?.getUserMedia));
await check("gamepadApi", () => Boolean(navigator.getGamepads));
await check("pointerLockApi", () => Boolean(document.body.requestPointerLock));
await check("audioContext", async () => {
  const audio = new AudioContext();
  await audio.resume();
  return audio.state;
});
await check("visibility", () => `${document.visibilityState}, focused: ${document.hasFocus()}`);
await new Promise((resolve) => setTimeout(resolve, 2000));
await check("framesPerSecond", () => new Promise((resolve) => {
  let frames = 0;
  const start = performance.now();
  const step = (now) => (now - start > 1500 ? resolve(Math.round(frames / 1.5)) : (frames++, requestAnimationFrame(step)));
  requestAnimationFrame(step);
}));
await check("websocketAllowed", () => new Promise((resolve, reject) => {
  const socket = new WebSocket("ws://127.0.0.1:__PORT__");
  socket.onmessage = (e) => resolve(e.data);
  socket.onerror = () => reject(new Error("socket failed"));
}));
await check("unlistedOriginBlocked", () => fetch("https://example.com/").then(() => false, () => true));
await check("packagedFetch", () => fetch("./index.html").then((r) => r.status));
await check("blobAudio", () => new Promise((resolve, reject) => {
  const audio = new Audio(tone());
  audio.onloadedmetadata = () => resolve(true);
  audio.onerror = () => reject(new Error("audio failed"));
}));
await check("packagedAudio", () => new Promise((resolve, reject) => {
  const audio = new Audio("./silence.wav");
  audio.onloadedmetadata = () => resolve(Math.round(audio.duration * 1000));
  audio.onerror = () => reject(new Error("audio failed"));
  audio.load();
}));
await check("wasm", () => WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => true));
await check("deniedCapability", () => bridge.invoke("clipboard.read").then(() => "ALLOWED", (e) => e.message));
await check("title", () => bridge.invoke("window.setTitle", { title: "GSE spike" }).then(() => "ok"));
await check("fullscreenState", () => bridge.invoke("window.isFullscreen"));

await bridge.invoke("storage.set", { key: "spike", value: JSON.stringify(results) });
await bridge.invoke("app.quit");
