import type { Manifest } from "@gse/schema";

type Value = string | boolean | { [key: string]: Value };

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function render(value: Value): string {
  if (typeof value === "string") return `<string>${escape(value)}</string>`;
  if (typeof value === "boolean") return value ? "<true/>" : "<false/>";
  const entries = Object.entries(value).map(([k, v]) => `<key>${escape(k)}</key>${render(v)}`);
  return `<dict>${entries.join("")}</dict>`;
}

/** Info.plist for the macOS app bundle. Usage texts appear only for granted capabilities. */
export function infoPlist(manifest: Manifest, executable: string): string {
  const has = (c: string) => (manifest.app.capabilities as string[]).includes(c);
  const values: { [key: string]: Value } = {
    CFBundleName: manifest.title,
    CFBundleDisplayName: manifest.title,
    CFBundleIdentifier: manifest.id,
    CFBundleVersion: manifest.version,
    CFBundleShortVersionString: manifest.version,
    CFBundleExecutable: executable,
    CFBundleIconFile: "icon.icns",
    CFBundlePackageType: "APPL",
    LSMinimumSystemVersion: "12.0",
    NSHighResolutionCapable: true,
  };
  if (has("camera")) values.NSCameraUsageDescription = `${manifest.title} uses the camera.`;
  if (has("microphone")) values.NSMicrophoneUsageDescription = `${manifest.title} uses the microphone.`;
  if (has("network")) {
    values.NSLocalNetworkUsageDescription = `${manifest.title} connects to game servers on your network.`;
    values.NSAppTransportSecurity = { NSAllowsLocalNetworking: true };
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    `<plist version="1.0">${render(values)}</plist>`,
    "",
  ].join("\n");
}

/** A title turned into a file name that both systems accept. */
export const safeFileName = (title: string): string =>
  title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[. ]+|[. ]+$/g, "") || "game";
