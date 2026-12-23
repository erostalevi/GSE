/**
 * Game archive read by the host: `[file data][index JSON][index length u64]
 * [total length u64]["GSEPAK01"]`. Read from the end, so it can be appended to an executable.
 */
import type { HostConfig } from "./hostConfig.ts";

export interface PakFile {
  name: string;
  data: Uint8Array;
}

export function buildPak(config: HostConfig, files: readonly PakFile[]): Buffer {
  if (!files.some((f) => f.name === "index.html")) {
    throw new Error("the build output has no index.html");
  }
  const entries: Record<string, [number, number]> = {};
  let offset = 0;
  for (const file of files) {
    entries[file.name] = [offset, file.data.length];
    offset += file.data.length;
  }
  const index = Buffer.from(JSON.stringify({ config, files: entries }));
  const footer = Buffer.alloc(24);
  footer.writeBigUInt64LE(BigInt(index.length), 0);
  footer.writeBigUInt64LE(BigInt(offset + index.length + footer.length), 8);
  footer.write("GSEPAK01", 16, "ascii");
  return Buffer.concat([...files.map((f) => f.data), index, footer]);
}
