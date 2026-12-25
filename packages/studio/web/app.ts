/** What every screen shares: the project, what is selected and redrawing. */
import type { Level, ObjectType, PlacedObject, Sheet } from "@gse/runtime/formats";
import type { Project } from "./core.ts";

export const TABS = ["Level", "Sprites", "Input", "Sounds", "Code"] as const;
export type Tab = (typeof TABS)[number] | "Play";

export interface View {
  left?: Node[];
  main: Node;
  right?: Node[];
  status?: (string | Node)[];
  /** Controls of the screen, shown in the top bar. */
  header?: Node[];
  stage?: boolean;
}

export interface App {
  project: Project;
  tab: Tab;
  level: string;
  /** Selected object of the level. */
  selected: string | null;
  panel: "properties" | "events";
  /** Script open in the code screen, and a line to show. */
  script: string | null;
  line: number | null;
  /** "Play from here": a point in the level. */
  playAt: [number, number] | null;
  go(tab: Tab): void;
  /** Opens a screen in a second window, which stays in step with this one. */
  popOut(view: Tab, file?: string): void;
  render(): void;
}

export const levelPath = (name: string) => `levels/${name}.level.json`;
export const typePath = (name: string) => `objects/${name}.object.json`;
export const sheetPath = (name: string) => `sheets/${name}.sheet.json`;

export const currentLevel = (app: App) => app.project.data<Level>(levelPath(app.level));
export const selectedObject = (app: App): PlacedObject | undefined => currentLevel(app)?.objects.find((o) => o.id === app.selected);
export const typeOf = (app: App, name: string) => app.project.data<ObjectType>(typePath(name));
/** A hand written sheet may leave out what games default. */
export function sheetOf(app: App, name?: string): Sheet | undefined {
  const data = name ? app.project.data<Sheet>(sheetPath(name)) : undefined;
  return data && { ...data, anchor: data.anchor ?? [0.5, 1], clips: data.clips ?? {} };
}
export const editLevel = (app: App, change: (level: Level) => void) => app.project.edit<Level>(levelPath(app.level), change);

/** Opens a script, creating the object's own file first when asked. */
export function openScript(app: App, path: string, line: number | null = null) {
  app.script = path;
  app.line = line;
  app.go("Code");
}
