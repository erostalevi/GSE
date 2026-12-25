/** Turning a built module into a script any page can include. */
export function wrapScript(module: string): string {
  const code = module.replace(/^export\s*\{\s*\};?\s*$/m, "");
  if (/^\s*(import|export)[\s{*]/m.test(code)) throw new Error("the game could not be packed into one script: it still imports or exports");
  // An ordinary script, so it also works from a file and needs no server settings.
  return `(async () => {
const __gseCanvas = document.currentScript?.dataset.canvas;
if (document.readyState === "loading") await new Promise((ready) => addEventListener("DOMContentLoaded", ready, { once: true }));
${code}
})().catch((error) => console.error("[game]", error));
`;
}

/** Elements of the game's own page, besides the canvas, that a web script cannot bring along. */
export function pageElements(html: string): string[] {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? "";
  const tags = body.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<([a-z][a-z0-9-]*)([^>]*)>/gi);
  return [...tags].filter(([, tag]) => !/^(script|canvas)$/i.test(tag))
    .map(([, tag, attributes]) => tag + (/\bid="([^"]*)"/.exec(attributes)?.[1]?.replace(/^/, "#") ?? ""));
}

export const exampleHtml = (name: string, title: string) => `<!doctype html>
<meta charset="utf-8">
<title>${title.replace(/[&<>]/g, "")}</title>
<style>body { max-width: 900px; margin: 40px auto; padding: 0 16px; font: 16px sans-serif; }</style>
<h1>${title.replace(/[&<>]/g, "")}</h1>
<p>Click the game to play.</p>
<canvas id="gse-${name}"></canvas>
<script src="${name}.js"></script>
`;
