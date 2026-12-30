import { dirname } from 'node:path';
import { workerData } from 'node:worker_threads';
import {
  openCommandCompactionDatabase,
  openResultCompactionDatabase,
} from '../../../core/database/index.ts';
import { answer_requests } from '../../../core/request_worker.ts';
import { register_test_root } from '../../../core/test_paths.ts';
import { compact_results } from './compact_results.ts';
import { compact_commands } from './compact_commands.ts';

const path = workerData as string;
register_test_root(dirname(path));
let database = openCommandCompactionDatabase(path);
const commands = compact_commands(database, path);
let results: ReturnType<typeof compact_results> | undefined;
answer_requests(() => {
  if (!results) {
    if (commands()) return true;
    const next = openResultCompactionDatabase(path);
    database.close();
    database = next;
    results = compact_results(database);
  }
  const more = results();
  if (!more) database.close();
  return more;
});
