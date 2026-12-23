export type Version = [number, number, number];

export function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)!;
  const y = parseVersion(b)!;
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/**
 * The newest version that can serve a project: same major and minor, and not older.
 * Patch releases apply on their own; anything else needs `gse update`.
 */
export function bestCompatible(engine: string, available: readonly string[]): string | null {
  const wanted = parseVersion(engine);
  if (!wanted) return null;
  const matches = available.filter((v) => {
    const found = parseVersion(v);
    return found && found[0] === wanted[0] && found[1] === wanted[1] && found[2] >= wanted[2];
  });
  return matches.sort(compareVersions).at(-1) ?? null;
}

export function latestVersion(available: readonly string[]): string | null {
  return available.filter((v) => parseVersion(v)).sort(compareVersions).at(-1) ?? null;
}
