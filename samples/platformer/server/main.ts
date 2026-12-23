import { createGameServer, serverOptionsFromEnv } from "@gse/net/server";
import { game } from "../shared/game.ts";

await createGameServer(game, serverOptionsFromEnv());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
