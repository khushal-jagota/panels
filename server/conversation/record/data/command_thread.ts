import { dirname } from 'node:path';
import { workerData } from 'node:worker_threads';
import { openCommandCompactionDatabase } from '../../../core/database/index.ts';
import { answer_requests } from '../../../core/request_worker.ts';
import { register_test_root } from '../../../core/test_paths.ts';
import { compact_commands } from './compact_commands.ts';

const path = workerData as string;
register_test_root(dirname(path));
const database = openCommandCompactionDatabase(path);
const batch = compact_commands(database, path);
answer_requests(() => {
  const more = batch();
  if (!more) database.close();
  return more;
});
