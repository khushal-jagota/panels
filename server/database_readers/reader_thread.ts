/** One reader: a read-only connection on its own thread. Each read opens its own transaction, so it
 * sees every write that committed before it. */
import { dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { PlannerError } from '../core/contracts.ts';
import { createReadAccess } from '../core/database/index.ts';
import { timed_task } from '../core/slow_tasks.ts';
import { register_test_root } from '../core/test_paths.ts';
import { READER_STATEMENT_LIMIT } from './configuration.ts';
import type { ReadJob, ReadReply } from './contracts.ts';
import { answer } from './reads.ts';

const { path } = workerData as { path: string };
const port = parentPort!;
// The main line already admitted this path. A test root that it registered is unknown here.
register_test_root(dirname(path));
const access = createReadAccess(path, { statementLimit: READER_STATEMENT_LIMIT });
port.on('message', (job: ReadJob | 'close') => {
  if (job === 'close') {
    access.close();
    port.close();
    return;
  }
  let reply: ReadReply;
  try {
    const body = timed_task(
      'reader.read',
      () => access.read((sql) => answer(sql, job.name, job.input)),
      job.name,
    );
    reply = { body };
  } catch (error) {
    reply =
      error instanceof PlannerError
        ? { refusal: { code: error.code, message: error.message, detail: error.detail } }
        : { fault: error };
  }
  port.postMessage(reply, 'body' in reply ? [reply.body.buffer] : []);
});
port.postMessage('ready');
