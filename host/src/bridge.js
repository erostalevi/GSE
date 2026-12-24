(() => {
  const config = __CONFIG__;
  const pending = new Map();
  let nextId = 0;
  const invoke = (cmd, args) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const message = JSON.stringify({ id, cmd, args: args ?? null });
      if (message.length > 32 * 1024 * 1024) return reject(new Error("message too large"));
      pending.set(id, { resolve, reject });
      window.ipc.postMessage(message);
    });
  const settle = (id, ok, value) => {
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (ok) call.resolve(value);
    else call.reject(new Error(value));
  };
  Object.defineProperty(window, "__GSE__", {
    value: Object.freeze({ config: Object.freeze(config), invoke, settle }),
  });
  if (config.devtools) {
    // Show the game's errors in the terminal running "gse dev".
    const report = (level, parts) => {
      const text = parts.map((p) => (p instanceof Error ? `${p.message}\n${p.stack ?? ""}` : typeof p === "string" ? p : JSON.stringify(p))).join(" ");
      invoke("dev.log", { level, text }).catch(() => {});
    };
    for (const level of ["error", "warn"]) {
      const original = console[level].bind(console);
      console[level] = (...parts) => (original(...parts), report(level, parts));
    }
    addEventListener("error", (e) => report("error", [e.error ?? e.message]));
    addEventListener("unhandledrejection", (e) => report("error", ["unhandled rejection:", e.reason]));
    addEventListener("securitypolicyviolation", (e) => report("error", [`blocked by the content policy: ${e.blockedURI}`]));
    addEventListener("keydown", (e) => {
      if (e.code === "F5" || (e.code === "KeyR" && (e.metaKey || e.ctrlKey))) location.reload();
    });
  }
  // Camera and microphone are also refused by the native permission handler.
  if (!config.capabilities.includes("gamepad") && navigator.getGamepads) {
    navigator.getGamepads = () => [];
  }
})();
