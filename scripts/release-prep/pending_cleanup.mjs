// Run with the package Node, from the repository root. Arguments match package_proof.ts.
// Add the old pending cleanup before the normal night on the same fictional home.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// Generate into a new private folder, then run its package_proof.ts with the usual arguments.
// The process check exempts only a command line that includes that filename.

async function pendingCleanup({ database, stage_pages, until, note }) {
  const fixtures = [
    ["concepts/test-stub", "concept", "Planning is useful."],
    [
      "people/test-pilot",
      "person",
      "Mira flies the yellow balloon every Tuesday.",
    ],
    [
      "sources/notes/test-ledger",
      "note",
      "The balloon log belongs in drawer 17.",
    ],
  ];
  const before = new Map();
  for (const [slug, type, body] of fixtures) {
    await stage_pages.write(
      slug,
      `---\ntype: ${type}\ntitle: ${slug}\n---\n\n${body}\n`,
    );
    const value = (await stage_pages.current(slug))?.content;
    if (!value?.includes(body)) throw new Error("Missing fixture " + slug);
    before.set(slug, value);
  }
  database.write((tx) =>
    tx.run(
      `INSERT INTO learning_work(kind,subject_id,moment,state,note,next_try_at,created_at,updated_at)
       VALUES('remove','ideas','2026-02-01','file','An old list',?,?,?)`,
      [Number.MAX_SAFE_INTEGER, 1, 1],
    ),
  );
  const finished = () =>
    database.read(
      (sql) =>
        sql.all(
          "SELECT state FROM learning_work WHERE kind='remove' AND moment='2026-02-01'",
        )[0]?.state === "done",
    );
  note(
    "The earlier pending cleanup runs without a new answer",
    await until(finished, 420, 1000),
  );
  for (const [slug, type] of fixtures) {
    const after = (await stage_pages.current(slug))?.content;
    if (type === "concept")
      console.log("Concept after cleanup", after ? "present" : "absent");
    else
      note("Unrelated page is unchanged: " + slug, after === before.get(slug));
  }
}

if (!process.argv[2])
  throw new Error("Provide a private folder for the generated fixture.");
const proof = readFileSync(
  "server/memory/testing/package_proof.ts",
  "utf8",
).replace(
  "if (claude) {",
  "if (!claude) throw new Error('Provide Claude for the cleanup test.');\nif (claude) {",
);
const anchor = "  await learned.close(";
if (proof.split(anchor).length !== 2)
  throw new Error("Check the package fixture first.");
const script = join(process.argv[2], "package_proof.ts");
writeFileSync(
  script,
  proof.replace(
    anchor,
    () =>
      `  await (${pendingCleanup})({ database, stage_pages, until, note });\n${anchor}`,
  ),
  { flag: "wx" },
);
