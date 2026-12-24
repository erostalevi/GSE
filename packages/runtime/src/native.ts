/** Window and system features. They exist only inside a GSE window. */
export interface NativeConfig {
  appId: string;
  title: string;
  version: string;
  capabilities: string[];
  multiplayer?: { master: string; allowCustomServer: boolean };
}

interface Bridge {
  config: NativeConfig;
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

export class NotNativeError extends Error {
  constructor() {
    super('this feature needs a GSE window: use "gse dev", not a browser');
    this.name = "NotNativeError";
  }
}

const bridge = () => (globalThis as { __GSE__?: Bridge }).__GSE__;

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const found = bridge();
  if (!found) throw new NotNativeError();
  return (await found.invoke(command, args)) as T;
}

export const isNative = () => bridge() !== undefined;
export const nativeConfig = () => bridge()?.config;

export const appWindow = {
  setTitle: (title: string) => invoke<void>("window.setTitle", { title }),
  setSize: (width: number, height: number) => invoke<void>("window.setSize", { width, height }),
  setFullscreen: (value: boolean) => invoke<void>("window.setFullscreen", { value }),
  isFullscreen: () => invoke<boolean>("window.isFullscreen"),
  quit: () => invoke<void>("app.quit"),
};

/** Saved data in the app's own folder. Needs the "storage" capability. */
export const storage = {
  async get<T = unknown>(key: string): Promise<T | null> {
    const text = await invoke<string | null>("storage.get", { key });
    return text === null ? null : (JSON.parse(text) as T);
  },
  set: (key: string, value: unknown) => invoke<void>("storage.set", { key, value: JSON.stringify(value) }),
  remove: (key: string) => invoke<void>("storage.remove", { key }),
  keys: () => invoke<string[]>("storage.keys"),
};

export const nativeFiles = {
  save: (name: string, text: string) => invoke<boolean>("files.save", { name, text }),
  open: (extensions: string[]) => invoke<{ name: string; text: string } | null>("files.open", { extensions }),
};

export const clipboard = {
  read: () => invoke<string>("clipboard.read"),
  write: (text: string) => invoke<void>("clipboard.write", { text }),
};
