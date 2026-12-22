// Time, on a STOPPED copy, the attention work that a start runs only when dispatch is on, with a
// release's own code. A rehearsal copy runs with dispatch off, so its start skips the second part.
//   1. The status of every conversation, as each start publishes it (server/core/server_services.ts).
//   2. reconcile_attention, which sets the alert flags from that status.
// Usage: <app>/node/bin/node attention_timing.ts <app>/server COPY_DB OUT_JSON
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const [server, path, out] = process.argv.slice(2) as [string, string, string];
if (path.startsWith('/home/vps/Deployments/Panels/current/')) throw new Error('never the live database');
const load = (file: string) => import(pathToFileURL(`${server}/${file}`).href);
const { createDatabase } = await load('core/database/index.ts');
const { reconcile_attention } = await load('notifications/data.ts');
const { SignalPublicationCoordinator } = await load('conversation/publication/coordinator.ts');
const database = createDatabase(path);
const publication = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
publication.bind_runtime(() => null);
const timed = (run: () => void): number => {
  const started = performance.now();
  run();
  return (performance.now() - started) / 1000;
};
const result: Record<string, unknown> = {
  publish_seconds: timed(() => publication.initialize()),
  reconcile_seconds: timed(() => database.write(reconcile_attention)),
  conversations: database.read((sql: any) => sql.get('SELECT count(*) AS n FROM conversations').n),
};
database.close();
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
