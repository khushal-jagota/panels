/** One reader: a read-only connection on its own thread. Each read opens its own transaction, so it
 * sees every write that committed before it. */
import { dirname } from 'node:path';
import { workerData } from 'node:worker_threads';
import { PlannerError } from '../core/contracts.ts';
import { createReadAccess } from '../core/database/index.ts';
import { answer_requests } from '../core/request_worker.ts';
import { timed_task } from '../core/slow_tasks.ts';
import { register_test_root } from '../core/test_paths.ts';
import { READER_STATEMENT_LIMIT } from './configuration.ts';
import type { ReadJob, ReadReply } from './contracts.ts';
import { answer } from './reads.ts';

const { path, cacheSizeKiB } = workerData as { path: string; cacheSizeKiB?: number };
// The main line already admitted this path. A test root that it registered is unknown here.
register_test_root(dirname(path));
const access = createReadAccess(path, { statementLimit: READER_STATEMENT_LIMIT, cacheSizeKiB });
function reply(job: ReadJob | 'ready'): ReadReply {
  if (job === 'ready') return 'ready';
  try {
    const body = timed_task('reader.read', () => answer(access, job.name, job.input), job.name);
    return { body };
  } catch (error) {
    if (error instanceof PlannerError)
      return { refusal: { code: error.code, message: error.message, detail: error.detail } };
    const { code } = error as { code?: string };
    return { fault: { error: error as Error, code } };
  }
}
answer_requests(reply, (result) =>
  result !== 'ready' && 'body' in result ? [result.body.buffer] : [],
);
