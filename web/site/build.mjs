/**
 * Writes the parts of `site/` that come from the app: the packages section, the packages page,
 * the characters and the light colours of the app on the landing page. It also writes the content security policy, which names each inline script. With `--check` it writes nothing and fails if one of them is old.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const here = dirname(fileURLToPath(import.meta.url)), site = resolve(here, "../../site");
const read = (/** @type {string} */ path) => readFileSync(resolve(here, path), "utf8");
/** @type {Map<string, string | Uint8Array>} */
const files = new Map([["pictures/grain.png", readFileSync(resolve(here, "../src/lib/storybook/grain.png"))]]);

async function script(/** @type {string} */ entry) {
  const result = await build({
    configFile: false, root: here, logLevel: "warn",
    experimental: { renderBuiltUrl: (name) => ({ runtime: JSON.stringify(`./${name}`) }) },
    build: {
      write: false, target: "es2022", modulePreload: false, assetsInlineLimit: 0,
      rollupOptions: { input: resolve(here, entry), output: { format: "iife", assetFileNames: "characters/[name][extname]" } },
    },
  });
  let code = "";
  for (const part of /** @type {import("vite").Rollup.RollupOutput} */ (result).output)
    if (part.type === "chunk") code += part.code.trim();
    else files.set(part.fileName, part.source);
  return code.replaceAll("</script", "<\\/script");
}
/** The section and the characters read the colours and times of the app. */
function tokens() {
  const source = read("../../assets/tokens.css");
  /** @type {Map<string, string>} */
  const found = new Map();
  const add = (/** @type {string} */ name) => {
    if (found.has(name)) return;
    const value = source.match(new RegExp(`^\\s*${name}:\\s*([^;]+);`, "m"))?.[1];
    if (!value) throw new Error(`assets/tokens.css has no ${name}`);
    found.set(name, value);
    for (const [, used] of value.matchAll(/var\((--[\w-]+)\)/g)) add(used);
  };
  for (const [, name] of source.matchAll(/^\s*(--colour-(?:\d+|gold|steel)-(?:deep|rest|lit|fill|light)):/gm)) add(name);
  for (const name of ["felt-ink", "felt-ivory", "media-overlay-text", "motion-fast", "motion-slow", "motion-enter", "seam-crossfade", "motion-loop-bounce", "motion-loop-spin"]) add(`--${name}`);
  return `:root{${[...found].map(([name, value]) => `${name}:${value}`).join(";")}}\n`;
}
/** The landing page draws the app in light mode. It names a colour of the app as `--app-<name>`, and gets its light value here. */
function app_colours(/** @type {string} */ page) {
  const source = read("../../assets/tokens.css");
  const light = [...source.matchAll(/^:root\[data-theme="light"\][^{]*{([^}]*)}/gm)].map(([, body]) => body).join("\n");
  /** @type {Map<string, string>} */
  const found = new Map();
  const add = (/** @type {string} */ name) => {
    if (found.has(name)) return;
    const pattern = new RegExp(`(?<![\\w-])--${name}:\\s*([^;]+);`);
    const value = (light.match(pattern) ?? source.match(pattern))?.[1];
    if (!value) throw new Error(`site/index.html uses --app-${name}, but assets/tokens.css has no --${name}`);
    found.set(name, value.replaceAll("var(--", "var(--app-"));
    for (const [, used] of value.matchAll(/var\(--([\w-]+)/g)) add(used);
  };
  for (const [, name] of page.matchAll(/var\(--app-([\w-]+)/g)) add(name);
  return `<style>\n:root{${[...found].sort().map(([name, value]) => `--app-${name}:${value}`).join(";")}}\n</style>\n`;
}
/** @param {string} text @param {RegExp} pattern */
function piece(text, pattern) {
  const found = text.match(pattern);
  if (!found) throw new Error(`site/index.html has no ${pattern}`);
  return found[0];
}

const [section_script, packages_script] = [await script("section.ts"), await script("packages.ts")];
const shared = tokens() + read("shared.css");
const SECTION = /<!-- packages section, built by web\/site\/build\.mjs -->[^]*<!-- end of packages section -->/;
const landing = readFileSync(resolve(site, "index.html"), "utf8");
const [start, end] = [piece(landing, /<!-- packages section, built by [^>]*-->/), "<!-- end of packages section -->"];
piece(landing, SECTION);
const COLOURS = /(<!-- app colours, built by [^>]*-->\n)[^]*?(<!-- end of app colours -->)/;
piece(landing, COLOURS);
const coloured = landing.replace(COLOURS, (all, first, last) => first + app_colours(landing.replace(all, "")) + last);
files.set("index.html", coloured.replace(SECTION, () =>
  `${start}\n<style>\n${shared}${read("section.css")}</style>\n${read("section.html")}<script>${section_script}</script>\n${end}`));
/** @type {Record<string, string>} */
const parts = {
  style: piece(landing, /(?<=<style>)[^]*?(?=<\/style>)/) + shared + read("packages.css"),
  brand: piece(landing, /<a class="brand"[^]*?<\/a>/),
  footer: piece(landing, /<footer[^]*?<\/footer>/),
  script: packages_script,
};
files.set("packages.html", read("packages.html").replace(/{{(\w+)}}/g, (_, name) => parts[name]));

const inline_scripts = ["index.html", "packages.html"].flatMap((name) =>
  [.../** @type {string} */ (files.get(name)).matchAll(/<script>([^]*?)<\/script>/g)].map(([, code]) =>
    `'sha256-${createHash("sha256").update(code).digest("base64")}'`));
const POLICY = /^  Content-Security-Policy: .*$/m, headers = readFileSync(resolve(site, "_headers"), "utf8");
if (!POLICY.test(headers)) throw new Error("site/_headers has no Content-Security-Policy");
files.set("_headers", headers.replace(POLICY, () => `  Content-Security-Policy: ${[
  "default-src 'none'",
  `script-src 'self' ${[...new Set(inline_scripts)].join(" ")}`,
  "connect-src 'self' https://packages.regularstaff.com",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self' data:", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'none'",
].join("; ")}`));

const old = [...files].filter(([name, content]) => {
  try { return !readFileSync(resolve(site, name)).equals(Buffer.from(content)); } catch { return true; }
});
if (!process.argv.includes("--check"))
  for (const [name, content] of old) {
    mkdirSync(dirname(resolve(site, name)), { recursive: true });
    writeFileSync(resolve(site, name), content);
  }
else if (old.length) {
  console.error(`These files in site/ are older than their source: ${old.map(([name]) => name).join(", ")}.\nRun: node web/site/build.mjs`);
  process.exitCode = 1;
}
