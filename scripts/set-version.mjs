// Sets one version across the repository: node scripts/set-version.mjs 0.2.0
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("usage: node scripts/set-version.mjs <major.minor.patch>");
  process.exit(1);
}
const files = ["package.json", ...["schema", "runtime", "net", "compile", "studio", "cli"].map((p) => `packages/${p}/package.json`)];
for (const file of files) {
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  pkg.version = version;
  // Every package of this repository pins its siblings; a stale pin would be looked up on npm.
  for (const name of Object.keys(pkg.dependencies ?? {})) if (name.startsWith("@gse/")) pkg.dependencies[name] = version;
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}
const cargo = "host/Cargo.toml";
writeFileSync(cargo, readFileSync(cargo, "utf8").replace(/^version = ".*"$/m, `version = "${version}"`));
// The lock names the package's version too, and `cargo build --locked` refuses a stale one.
const lock = "host/Cargo.lock";
writeFileSync(lock, readFileSync(lock, "utf8").replace(/(name = "gse-host"\r?\nversion = )"[^"]*"/, `$1"${version}"`));

for (const sample of readdirSync("samples", { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const file = `samples/${sample.name}/manifest.gse.json`;
  writeFileSync(file, readFileSync(file, "utf8").replace(/("engine"\s*:\s*")[^"]*(")/, `$1${version}$2`));
}
