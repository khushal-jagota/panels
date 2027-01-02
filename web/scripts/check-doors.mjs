import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// These folders are modules with one door: other code imports only their index.ts.
const modules = ["lib/lists", "lib/pageWords"];

const source = fileURLToPath(new URL("../src/", import.meta.url));
let refused = 0;
for (const file of readdirSync(source, { recursive: true }).filter((name) => /\.(svelte|ts)$/.test(name))) {
  for (const [, path] of readFileSync(join(source, file), "utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
    const target = resolve(source, dirname(file), path);
    for (const module of modules) {
      const folder = join(source, module);
      if (join(source, file).startsWith(folder + sep) || !target.startsWith(folder + sep) || /^index(\.ts)?$/.test(target.slice(folder.length + 1))) continue;
      console.error(`src/${file}: import from src/${module}/index.ts, not from ${path}.`);
      refused += 1;
    }
  }
}
if (refused) process.exit(1);
