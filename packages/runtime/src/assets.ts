export type AssetList = Record<string, string>;

export interface Assets {
  image(key: string): HTMLImageElement;
  audio(key: string): HTMLAudioElement;
  json<T = unknown>(key: string): T;
}

function element<T extends HTMLImageElement | HTMLAudioElement>(el: T, url: string, ready: string): Promise<T> {
  return new Promise((resolve, reject) => {
    el.addEventListener(ready, () => resolve(el), { once: true });
    el.addEventListener("error", () => reject(new Error(`cannot load ${url}`)), { once: true });
    el.src = url;
  });
}

async function loadOne(url: string): Promise<unknown> {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(path)) return element(new Image(), url, "load");
  if (/\.(mp3|ogg|wav|m4a)$/.test(path)) {
    const audio = new Audio();
    audio.preload = "auto";
    return element(audio, url, "loadedmetadata");
  }
  if (path.endsWith(".json")) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
    return response.json();
  }
  throw new Error(`unknown asset type: ${url}`);
}

/** Loads images, audio and JSON, reporting progress from 0 to 1. */
export async function loadAssets(list: AssetList, onProgress?: (done: number) => void): Promise<Assets> {
  const loaded = new Map<string, unknown>();
  const entries = Object.entries(list);
  await Promise.all(
    entries.map(async ([key, url]) => {
      loaded.set(key, await loadOne(url));
      onProgress?.(loaded.size / entries.length);
    }),
  );
  const get = (key: string): any => {
    if (!loaded.has(key)) throw new Error(`asset not loaded: ${key}`);
    return loaded.get(key);
  };
  return { image: get, audio: get, json: get };
}
