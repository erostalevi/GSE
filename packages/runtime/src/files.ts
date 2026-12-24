/**
 * Files the player picks: sharing levels, exporting replays. In a GSE window this needs
 * the "files" capability; only the file chosen in the system dialog is read or written.
 */
import { isNative, nativeFiles } from "./native.ts";

/** Returns false when the player cancels. */
export async function exportFile(name: string, text: string): Promise<boolean> {
  if (isNative()) return nativeFiles.save(name, text);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text]));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return true;
}

/** Returns null when the player cancels. `extensions` are without dots. */
export async function importFile(extensions: string[] = []): Promise<{ name: string; text: string } | null> {
  if (isNative()) return nativeFiles.open(extensions);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = extensions.map((e) => `.${e}`).join(",");
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      resolve(file ? { name: file.name, text: await file.text() } : null);
    });
    input.click();
  });
}
