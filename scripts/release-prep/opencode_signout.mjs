import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
for (const checkout of process.argv.slice(2)) {
  const load = (p) => import(join(checkout, 'server', p + '.ts'));
  const { ChildProcesses } = await load('lifecycle/owned_processes');
  const { SignInEngine } = await load('drivers/sign_in/engine');
  const { opencode_driver } = await load('drivers/opencode/driver');
  const { executor } = await load('drivers/opencode/runtime');
  const { configuration } = await load('drivers/opencode/configuration');
  const home = mkdtempSync(join(tmpdir(), 'signout-'));
  try {
    const provider = join(home, 'providers/opencode');
    mkdirSync(provider, { recursive: true });
    const environment = {
      HOME: home,
      PATH: process.env.PATH,
      REGULAR_STAFF_EXECUTOR_ROOT: join(home, 'executor'),
      OPENCODE_CONFIG_DIR: provider,
      XDG_DATA_HOME: join(home, 'data'),
    };
    const folder = join(Object.fromEntries(configuration(environment)).XDG_DATA_HOME, 'opencode');
    if (!folder.startsWith(home + '/')) throw Error('Expected private storage');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'opencode.db');
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE credential(id TEXT PRIMARY KEY,integration_id TEXT,value TEXT); INSERT INTO credential VALUES ('one','openai','{}'),('two','openai','{}'),('three','other','{}')",
    );
    const program = join(home, 'fake');
    writeFileSync(
      program,
      `#!/usr/bin/node
if(process.argv[3]==='logout'){
 if(!process.argv[5])process.exit(1);
 new (require('node:sqlite').DatabaseSync)(${JSON.stringify(file)}).prepare('DELETE FROM credential WHERE id=?').run(process.argv[5]);
}`,
      { mode: 0o700 },
    );
    const engine = new SignInEngine({
      ...executor,
      label: 'Test',
      manifest: opencode_driver.manifest,
      environment,
      home: provider,
      executable: () => program,
      child_processes: new ChildProcesses(),
      read_login: async () => ({ status: 'unauthenticated', account_label: null }),
    });
    await engine.sign_out();
    console.log(
      db
        .prepare(
          'SELECT integration_id,count(*) AS remaining FROM credential GROUP BY integration_id',
        )
        .all(),
    );
    db.close();
  } finally {
    rmSync(home, { recursive: true });
  }
}
