/** Code completion for what GSE scripts can use without importing anything. */
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";

const list = (type: string, text: string): Completion[] =>
  text.split("|").map((entry) => {
    const [label, detail] = entry.split(": ");
    return { label, detail, type };
  });

const MEMBERS: Record<string, Completion[]> = {
  self: list("property", "x: position|y: position|vx: speed|vy: speed|w: width|h: height|facing: 1 or -1|ground: on the ground|visible|player: number or null|props|percent|stocks|id|type|play: (clip)|destroy: ()|send: (name, ...args)|damage: (amount, pushX, pushY)"),
  level: list("property", "width|height|get: (id)|all: (type?)|win: (player)|spawn: (type, x, y)"),
};

const GLOBALS = [
  ...list("variable", "self: this object|level|time: seconds|dt: seconds per step"),
  ...list("function", "signal: () a new event|random: () 0 to 1|destroy: (object?)|after: (seconds, fn)|sound: (name)|effect: (name, at?)|shake: (amount)|button: (name)|ref: (id)"),
  ...list("keyword", "@tunable: (label, min, max)|@watch: (label)|@shared: (scope)|@saved|@local|@synced|@every: (seconds)|@cooldown: (seconds)|@on: (event)|@event: (label)"),
];

/** `events` are offered after "function ", as they run when named that way. */
export function scriptCompletion(events: readonly string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const member = context.matchBefore(/\b(self|level|other)\.\w*/);
    if (member) {
      const [owner, typed] = member.text.split(".");
      return { from: member.to - typed.length, options: MEMBERS[owner === "other" ? "self" : owner], validFor: /^\w*$/ };
    }
    const declaring = context.matchBefore(/function\s+\w*/);
    if (declaring) {
      const typed = declaring.text.split(/\s+/)[1] ?? "";
      return { from: declaring.to - typed.length, options: events.map((label) => ({ label, type: "function" })), validFor: /^\w*$/ };
    }
    const word = context.matchBefore(/@?\w+/);
    if (!word && !context.explicit) return null;
    return { from: word?.from ?? context.pos, options: GLOBALS, validFor: /^@?\w*$/ };
  };
}
