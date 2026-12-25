/**
 * Actions mapped to inputs. Bindings are `KeyboardEvent.code` values ("Space", "KeyW"),
 * "Mouse0".."Mouse2", "Pad0".."Pad16", or "PadLeft"/"PadRight"/"PadUp"/"PadDown" (left stick).
 */
import { embedded } from "./embed.ts";

export interface InputOptions {
  target?: EventTarget;
  gamepads?: () => (Gamepad | null)[];
}

const DEAD_ZONE = 0.5;

/** Keys typed into a form field belong to the field, not to the game. */
const isTyping = (target: any) =>
  Boolean(target) && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable === true);

export function createInput<A extends string>(bindings: Record<A, readonly string[]>, options: InputOptions = {}) {
  const inPage = options.target ? null : (embedded()?.canvas ?? null);
  const target = options.target ?? inPage ?? window;
  const gamepads = options.gamepads ?? (() => navigator.getGamepads?.() ?? []);
  const held = new Set<string>();
  const padHeld = new Set<string>();
  const pressed = new Set<string>();
  const bound = new Set(Object.values<readonly string[]>(bindings).flat());
  const pointer = { x: 0, y: 0 };

  const press = (code: string) => {
    if (!held.has(code)) pressed.add(code);
    held.add(code);
  };
  const listeners: Record<string, (event: any) => void> = {
    keydown: (e) => {
      if (isTyping(e.target)) return;
      // Keep arrows and space from scrolling the page.
      if (bound.has(e.code)) e.preventDefault?.();
      if (!e.repeat) press(e.code);
    },
    keyup: (e) => void held.delete(e.code),
    mousedown: (e) => press(`Mouse${e.button}`),
    mouseup: (e) => void held.delete(`Mouse${e.button}`),
    mousemove: (e) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
    },
    // Releases are lost while another window has focus.
    blur: () => held.clear(),
  };
  for (const [name, listener] of Object.entries(listeners)) target.addEventListener(name, listener);
  // A button let go outside the canvas is still let go.
  if (inPage) window.addEventListener("mouseup", listeners.mouseup);

  const isHeld = (code: string) => held.has(code) || padHeld.has(code);

  return {
    /** Pointer position in window pixels. See `screen.toGame` for game coordinates. */
    pointer,
    isDown: (action: A) => bindings[action].some(isHeld),
    /** True once per press, until `endUpdate`. */
    wasPressed: (action: A) => bindings[action].some((code) => pressed.has(code)),
    /** Call once per frame to read gamepads. */
    poll() {
      const now = new Set<string>();
      for (const pad of gamepads()) {
        if (!pad) continue;
        pad.buttons.forEach((button, i) => button.pressed && now.add(`Pad${i}`));
        const [x = 0, y = 0] = pad.axes;
        if (x < -DEAD_ZONE) now.add("PadLeft");
        if (x > DEAD_ZONE) now.add("PadRight");
        if (y < -DEAD_ZONE) now.add("PadUp");
        if (y > DEAD_ZONE) now.add("PadDown");
      }
      for (const code of now) if (!padHeld.has(code)) pressed.add(code);
      padHeld.clear();
      for (const code of now) padHeld.add(code);
    },
    /** Call at the end of each update. */
    endUpdate: () => pressed.clear(),
    dispose() {
      for (const [name, listener] of Object.entries(listeners)) target.removeEventListener(name, listener);
      if (inPage) window.removeEventListener("mouseup", listeners.mouseup);
    },
  };
}
