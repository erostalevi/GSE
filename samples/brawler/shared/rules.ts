/** Online rules: the server runs these, and the client needs the same version. */
import { worldRules } from "@gse/runtime";
import { files } from "./files.ts";

export const rules = worldRules("brawler", files);
