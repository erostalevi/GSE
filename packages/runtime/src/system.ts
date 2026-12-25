/** The keys the player itself uses, apart from the game's actions. */
export const SYSTEM_KEYS = {
  pause: "KeyP", step: "KeyO", build: "Tab", undo: "KeyZ", layer: "KeyL", reset: "KeyN", export: "KeyX", import: "KeyI",
  back: "BracketLeft", forward: "BracketRight", boxes: "KeyB", restart: "KeyR", mute: "KeyM", fast: "ShiftLeft",
  panLeft: "ArrowLeft", panRight: "ArrowRight", panUp: "ArrowUp", panDown: "ArrowDown",
};
export type SystemKey = keyof typeof SYSTEM_KEYS;

const DEBUG: SystemKey[] = ["pause", "step", "back", "forward", "boxes", "fast"];
const BUILD: SystemKey[] = ["build", "undo", "layer", "reset", "export", "import", "panLeft", "panRight", "panUp", "panDown"];

/**
 * Bindings for the keys that do something here. Debug keys need `debug`, building keys need
 * `maker`. Restart is always bound: a finished match may start again. A key the game binds
 * is left to the game, except those of the builder.
 */
export function systemBindings(options: { debug: boolean; maker: boolean; bound: ReadonlySet<string> }): Record<string, string[]> {
  return Object.fromEntries(Object.entries(SYSTEM_KEYS).map(([name, code]) => {
    const key = name as SystemKey;
    const wanted = (DEBUG.includes(key) && options.debug) || (BUILD.includes(key) && options.maker) || key === "restart" || key === "mute"
      || (key === "fast" && options.maker);
    const taken = options.bound.has(code) && !/^(pan|build|fast)/.test(name);
    return [`gse:${name}`, wanted && !taken ? [code] : []];
  }));
}
