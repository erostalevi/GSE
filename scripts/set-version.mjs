// Sets one version across the repository: node scripts/set-version.mjs 0.2.0
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("usage: node scripts/set-version.mjs <major.minor.patch>");
  process.exit(1);
}
const files = ["package.json", ...["schema", "runtime", "net", "compile", "cli"].map((p) => `packages/${p}/package.json`)];
for (const file of files) {
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  pkg.version = version;
  if (pkg.dependencies?.["@gse/schema"]) pkg.dependencies["@gse/schema"] = version;
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}
const cargo = "host/Cargo.toml";
writeFileSync(cargo, readFileSync(cargo, "utf8").replace(/^version = ".*"$/m, `version = "${version}"`));

for (const sample of readdirSync("samples", { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const file = `samples/${sample.name}/manifest.gse.json`;
  writeFileSync(file, readFileSync(file, "utf8").replace(/("engine"\s*:\s*")[^"]*(")/, `$1${version}$2`));
}
