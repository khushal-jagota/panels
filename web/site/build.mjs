/**
 * Writes the parts of `site/` that come from the app: the packages section, the packages page, the performance review page,
 * the docs, the sitemap, the characters and the light colours of the app on the landing page. It also writes the content security policy, which names each inline script. With `--check` it writes nothing and fails if one of them is old.
 * `--publish FOLDER` builds the upload including the sample workspace, without held pages.
 * `--preview FOLDER` writes a copy of the whole website there, with the held pages of the docs.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { workspace } from "./workspace/build.mjs";
import { build } from "vite";
import { docs, slug } from "./docs.mjs";
import { HELD, MOVED } from "./docs/list.mjs";
import { docs_page, docs_text, sitemap } from "./docs_page.mjs";

const here = dirname(fileURLToPath(import.meta.url)), site = resolve(here, "../../site");
const read = (/** @type {string} */ path) => readFileSync(resolve(here, path), "utf8");
const preview = process.argv.includes("--preview");
const destination = preview ? "--preview" : "--publish";
const folder = process.argv.includes(destination) ? process.argv[process.argv.indexOf(destination) + 1] : undefined;
if (process.argv.includes(destination) && !folder) throw new Error(`Give ${destination} a folder`);
/** @type {Map<string, string | Uint8Array>} */
const files = new Map([["pictures/grain.png", readFileSync(resolve(here, "../src/lib/storybook/grain.png"))]]);

/** @param {string} entry @param {string} root where the website starts, seen from the page */
async function script(entry, root = "./") {
  const result = await build({
    configFile: false, root: here, logLevel: "warn",
    define: entry === "packages.ts" ? { SERVICE_NAMES: JSON.stringify(Object.fromEntries(
      JSON.parse(read("../../server/connections/catalog/services.json")).services.map(
        (/** @type {{service:string, name:string}} */ item) => [item.service, item.name]
      )
    )) } : {},
    experimental: { renderBuiltUrl: (name) => ({ runtime: JSON.stringify(root + name) }) },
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
/** The gutters of the docs are the frame of the app at its default strength, Calm: the deep step of a colour over the ground. */
function frame_colours() {
  const source = read("../../assets/tokens.css");
  const value = (/** @type {string} */ name, text = source) => {
    const found = text.match(new RegExp(`(?<![\\w-])--${name}:\\s*([^;]+);`))?.[1];
    if (!found) throw new Error(`assets/tokens.css has no --${name}`);
    return found;
  };
  const calm = piece(source, /^\[data-stage-seams\][^{]*{[^}]*}/m), light = piece(source, /^:root\[data-theme="light"\] {[^}]*--paper-ground[^}]*}/m);
  const strength = (/** @type {string} */ text) => `${Number(value("frame-strength", text)) * 100}%`;
  const [on_dark, on_light] = [strength(source), strength(piece(source, /^:root\[data-theme="light"\] {[^}]*--frame-strength[^}]*}/m))];
  const names = [...source.matchAll(/^\s*--light-theme-(colour-\w+)-deep:/gm)].map(([, name]) => name);
  return `:root{${names.map((name) => {
    const deep = calm.includes(`--${name}-deep:`) ? value(`${name}-deep`, calm) : value(`${name}-deep`);
    return `--frame-${name}:light-dark(color-mix(in srgb,${value(`light-theme-${name}-deep`)} ${on_light},${value("paper-ground", light)}),color-mix(in srgb,${deep} ${on_dark},${value("stage-ground")}))`;
  }).join(";")}}\n`;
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
  if (!found) throw new Error(`The source has no ${pattern}`);
  return found[0];
}

const [section_script, packages_script, review_script] = [await script("landing.ts"), await script("packages.ts"), await script("review.ts")];
const shared = tokens() + read("shared.css");
const SECTION = /<!-- packages section, built by web\/site\/build\.mjs -->[^]*<!-- end of packages section -->/;
const landing = readFileSync(resolve(site, "index.html"), "utf8");
const [start, end] = [piece(landing, /<!-- packages section, built by [^>]*-->/), "<!-- end of packages section -->"];
piece(landing, SECTION);
const COLOURS = /(<!-- app colours, built by [^>]*-->\n)[^]*?(<!-- end of app colours -->)/;
piece(landing, COLOURS);
const coloured = landing.replace(COLOURS, (all, first, last) => first + app_colours(landing.replace(all, "")) + last);
files.set("index.html", coloured.replace(SECTION, () =>
  `${start}\n<style>\n${shared}${read("section.css")}${read("ask.css")}</style>\n${read("section.html")}<script>${section_script}</script>\n${end}`));
/** @type {Record<string, string>} */
const parts = {
  style: piece(landing, /(?<=<style>)[^]*?(?=<\/style>)/) + shared + read("packages.css"),
  brand: piece(landing, /<a class="brand"[^]*?<\/a>/),
  footer: piece(landing, /<footer[^]*?<\/footer>/),
  script: packages_script,
};
files.set("packages.html", read("packages.html").replace(/{{(\w+)}}/g, (_, name) => parts[name]));
/** @type {Record<string, string>} */
const review_parts = { ...parts, style: piece(landing, /(?<=<style>)[^]*?(?=<\/style>)/) + tokens() + read("review.css"), script: review_script };
files.set("review.html", read("review.html").replace(/{{(\w+)}}/g, (_, name) => review_parts[name]));

/** Every page of the docs uses these files, so a visitor loads them one time. */
const pages = docs(preview), font = /url\(data:font\/woff2;base64,([^)]+)\)/;
const part_of = (/** @type {RegExp} */ pattern, text = landing) => Buffer.from(piece(text, pattern).replace(pattern, "$1"), "base64");
files.set("docs/inter.woff2", part_of(font));
files.set("docs/logo.webp", readFileSync(resolve(site, "pictures/mark-0.webp")));
files.set("docs/docs.css", piece(landing, /@font-face{[^}]*}/).replace(font, "url(./inter.woff2)") + "\n" + tokens() + frame_colours() + read("docs.css") + read("ask.css").replaceAll("./pictures/", "../pictures/"));
files.set("docs/docs.js", await script("docs.ts", "../"));
files.set("docs/all.txt", docs_text(pages));
files.set("_redirects", Object.entries(MOVED).map(([old, title]) => {
  if (!pages.some((page) => page.title === title)) throw new Error(`docs/list.mjs moves ${old} to a page that does not exist: ${title}`);
  return `/docs/${old} /docs/${slug(title)} 301\n`;
}).join(""));
// A preview has the held pages, but its sitemap does not.
files.set("sitemap.xml", sitemap(pages.filter((page) => !HELD.includes(page.title))));
for (const page of pages) files.set(`docs/${page.address === "./" ? "index" : page.slug}.html`, docs_page(page, pages));

const inline_scripts = [...files.keys()].filter((name) => name.endsWith(".html")).flatMap((name) =>
  [.../** @type {string} */ (files.get(name)).matchAll(/<script>([^]*?)<\/script>/g)].map(([, code]) =>
    `'sha256-${createHash("sha256").update(code).digest("base64")}'`));
const POLICY = /^  Content-Security-Policy: .*$/m, headers = readFileSync(resolve(site, "_headers"), "utf8");
if (!POLICY.test(headers)) throw new Error("site/_headers has no Content-Security-Policy");
files.set("_headers", headers.replace(POLICY, () => `  Content-Security-Policy: ${[
  "default-src 'none'", "frame-src 'self'",
  `script-src 'self' ${[...new Set(inline_scripts)].join(" ")}`,
  "connect-src 'self' data: https://packages.regularstaff.com https://api.github.com",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self' data:", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'none'",
].join("; ")}`));

// App screens change independently of the website. Build the sample from this
// revision for every output, but only compare tracked files in --check.
const sample = await workspace(files.get("docs/inter.woff2"));
const out = folder ? resolve(folder) : site;
if (folder) cpSync(site, out, {
  recursive: true,
  filter: path => path !== resolve(site, "README.md") && path !== resolve(site, ".gitignore"),
});
const gone = (existsSync(resolve(out, "docs")) ? readdirSync(resolve(out, "docs")) : []).map((name) => `docs/${name}`).filter((name) => !files.has(name));
const old = [...files].filter(([name, content]) => {
  try { return !readFileSync(resolve(out, name)).equals(Buffer.from(content)); } catch { return true; }
});
if (!process.argv.includes("--check")) {
  for (const name of gone) rmSync(resolve(out, name));
  for (const [name, content] of [...old, ...sample]) {
    mkdirSync(dirname(resolve(out, name)), { recursive: true });
    writeFileSync(resolve(out, name), content);
  }
}
else if (old.length || gone.length) {
  console.error(`These files in site/ are older than their source: ${[...old.map(([name]) => name), ...gone].join(", ")}.\nRun: node web/site/build.mjs`);
  process.exitCode = 1;
}
