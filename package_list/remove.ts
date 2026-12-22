/** Take one package off the list for good: `node package_list/remove.ts PACKAGE_ID`. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const id = process.argv[2] ?? "";
if (!/^[a-f0-9]{24}$/.test(id)) {
  console.error("Use: node package_list/remove.ts PACKAGE_ID");
  process.exit(1);
}
// Any further arguments go to Wrangler, for example --local for a private copy.
const target = process.argv.length > 3 ? process.argv.slice(3) : ["--remote"];
const sql = `UPDATE packages SET removed = 1, package = '{}', summary = '{}' WHERE id = '${id}' RETURNING id`;
const result = spawnSync(
  "npx",
  [
    "wrangler",
    "d1",
    "execute",
    "regularstaff-packages",
    "--command",
    sql,
    ...target,
  ],
  { cwd: fileURLToPath(new URL(".", import.meta.url)), stdio: "inherit" },
);
process.exit(result.status ?? 1);
