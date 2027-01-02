import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Each of these folders has one door, its index.ts. Other parts import nothing else of it.
const modules = ["lib/things", "lib/notebook", "lib/pageWords"];
const source = fileURLToPath(new URL("../src/", import.meta.url));
const imported = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
let refused = 0;
for (const file of readdirSync(source, { recursive: true }).map(String)) {
  if (!/\.(svelte|ts|tsx)$/.test(file)) continue;
  for (const [, path] of readFileSync(join(source, file), "utf8").matchAll(imported)) {
    const target = relative(source, resolve(source, dirname(file), path)).replaceAll("\\", "/");
    const module = modules.find((name) => target.startsWith(`${name}/`) && !file.replaceAll("\\", "/").startsWith(`${name}/`));
    if (!module || /^index(?:\.ts)?$/.test(target.slice(module.length + 1))) continue;
    console.error(`src/${file}: import ${target} through ${module}/index.ts. That file is its one door.`);
    refused += 1;
  }
}
if (refused) process.exit(1);
