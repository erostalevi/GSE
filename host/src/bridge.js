(() => {
  const config = __CONFIG__;
  const pending = new Map();
  let nextId = 0;
  const invoke = (cmd, args) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      window.ipc.postMessage(JSON.stringify({ id, cmd, args: args ?? null }));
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
  // Camera and microphone are also refused by the native permission handler.
  if (!config.capabilities.includes("gamepad") && navigator.getGamepads) {
    navigator.getGamepads = () => [];
  }
})();
