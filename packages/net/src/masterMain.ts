#!/usr/bin/env node
import { createMaster } from "./master.ts";

const key = process.env.GSE_MASTER_KEY;
if (!key) {
  console.error("set GSE_MASTER_KEY to a long random secret");
  process.exit(1);
}
const master = await createMaster({
  key,
  port: Number(process.env.GSE_MASTER_PORT ?? 20090),
  host: process.env.GSE_MASTER_HOST,
  trustProxy: process.env.GSE_MASTER_TRUST_PROXY === "1",
});
console.log(`master listening on port ${master.port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
