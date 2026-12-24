/**
 * The brawler's game server. Vite loads the rules, so the server reads the same files and
 * compiles the same scripts as the game.
 */
import { createGameServer, serverOptionsFromEnv } from "@gse/net/server";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null, ws: false }, appType: "custom" });
const { rules } = (await vite.ssrLoadModule("/shared/rules.ts")) as typeof import("../shared/rules.ts");
await createGameServer(rules, serverOptionsFromEnv());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
