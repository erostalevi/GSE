/**
 * Actions mapped to inputs. Bindings are `KeyboardEvent.code` values ("Space", "KeyW"),
 * "Mouse0".."Mouse2", "Pad0".."Pad16", or "PadLeft"/"PadRight"/"PadUp"/"PadDown" (left stick).
 */
import { embedded } from "./embed.ts";

export interface InputOptions {
  target?: EventTarget;
  gamepads?: () => (Gamepad | null)[];
  /** Which connected pad, counting from 0, an action reads; any pad when undefined. */
  padFor?: (action: string) => number | undefined;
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
  /** Buttons held on each connected pad, in the browser's order. */
  let pads: Set<string>[] = [];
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

  const padPressed: Set<string>[] = [];
  /** Whether a binding is in the keys and mouse, or in the pads this action reads. */
  const within = (keys: Set<string>, buttons: Set<string>[], action: A) => {
    const own = options.padFor?.(action);
    const read = own === undefined ? buttons : [buttons[own]];
    return (code: string) => keys.has(code) || read.some((pad) => !!pad?.has(code));
  };

  return {
    /** Pointer position in window pixels. See `screen.toGame` for game coordinates. */
    pointer,
    isDown: (action: A) => bindings[action].some(within(held, pads, action)),
    /** True once per press, until `endUpdate`. */
    wasPressed: (action: A) => bindings[action].some(within(pressed, padPressed, action)),
    /** Call once per frame to read gamepads. */
    poll() {
      const next = [...gamepads()].filter((pad) => !!pad).map((pad) => {
        const now = new Set<string>();
        pad.buttons.forEach((button, i) => button.pressed && now.add(`Pad${i}`));
        const [x = 0, y = 0] = pad.axes;
        if (x < -DEAD_ZONE) now.add("PadLeft");
        if (x > DEAD_ZONE) now.add("PadRight");
        if (y < -DEAD_ZONE) now.add("PadUp");
        if (y > DEAD_ZONE) now.add("PadDown");
        return now;
      });
      next.forEach((now, n) => {
        for (const code of now) if (!pads[n]?.has(code)) (padPressed[n] ??= new Set()).add(code);
      });
      pads = next;
    },
    /** Call at the end of each update. */
    endUpdate() {
      pressed.clear();
      padPressed.length = 0;
    },
    dispose() {
      for (const [name, listener] of Object.entries(listeners)) target.removeEventListener(name, listener);
      if (inPage) window.removeEventListener("mouseup", listeners.mouseup);
    },
  };
}
