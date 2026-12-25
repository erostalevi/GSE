#!/usr/bin/env node
import { createMaster } from "./master.ts";

// Empty means unset: compose passes both variables even when only one is filled in.
const key = process.env.GSE_MASTER_KEY || undefined;
// "scl:<key>,mia:<key>" gives each game server its own key.
const pairs = (process.env.GSE_MASTER_KEYS ?? "").split(",").filter((p) => p.includes(":"));
const serverKeys = pairs.length
  ? Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf(":")).trim(), p.slice(p.indexOf(":") + 1).trim()]))
  : undefined;
if (!key && !serverKeys) {
  console.error("set GSE_MASTER_KEY, or GSE_MASTER_KEYS, to long random secrets");
  process.exit(1);
}
const master = await createMaster({
  key,
  serverKeys,
  port: Number(process.env.GSE_MASTER_PORT ?? 20090),
  // Local by default: put an HTTPS proxy in front. The container image listens on all interfaces.
  host: process.env.GSE_MASTER_HOST ?? "127.0.0.1",
  trustProxy: process.env.GSE_MASTER_TRUST_PROXY === "1",
});
console.log(`master listening on port ${master.port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
