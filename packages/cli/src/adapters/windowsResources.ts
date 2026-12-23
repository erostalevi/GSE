/** Sets the icon and version details of a Windows executable. */
import * as ResEdit from "resedit";
import type { Manifest } from "@gse/schema";

const LANG = 1033;

export function brandExecutable(host: Buffer, ico: Buffer, manifest: Manifest): Buffer {
  const exe = ResEdit.NtExecutable.from(host, { ignoreCert: true });
  const resources = ResEdit.NtExecutableResource.from(exe);

  const icons = ResEdit.Data.IconFile.from(ico).icons.map((item) => item.data);
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, LANG, icons);

  const [major = 0, minor = 0, patch = 0] = manifest.version.split(".").map(Number);
  const info = ResEdit.Resource.VersionInfo.createEmpty();
  info.lang = LANG;
  info.setFileVersion(major, minor, patch, 0, LANG);
  info.setProductVersion(major, minor, patch, 0, LANG);
  info.setStringValues(
    { lang: LANG, codepage: 1200 },
    { ProductName: manifest.title, FileDescription: manifest.title },
  );
  info.outputToResourceEntries(resources.entries);

  resources.outputResource(exe);
  return Buffer.from(exe.generate());
}
