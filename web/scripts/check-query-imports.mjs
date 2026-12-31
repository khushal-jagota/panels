import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Pages must read through src/lib/createQuery.ts, or they can miss an answer.
const source = fileURLToPath(new URL("../src/", import.meta.url));
const direct = /(?:import|export)\s*(?:\*(?:\s*as\s+\w+)?|\{[^}]*\bcreateQuery\b[^}]*\})\s*from\s*["']@tanstack\/svelte-query["']/;
const refused = readdirSync(source, { recursive: true })
  .filter((file) => /\.(svelte|ts)$/.test(file) && file !== join("lib", "createQuery.ts"))
  .filter((file) => direct.test(readFileSync(join(source, file), "utf8")));
for (const file of refused) {
  console.error(`src/${file}: import createQuery from ${relative(join(source, file, ".."), join(source, "lib", "createQuery")) || "./createQuery"}, not from @tanstack/svelte-query.`);
}
if (refused.length) process.exit(1);
