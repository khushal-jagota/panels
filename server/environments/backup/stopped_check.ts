/** Reads only. The installer holds the checkpoint guard until both workers exit. */
import { parentPort, workerData } from 'node:worker_threads';
import { verifyDatabaseIntegrity } from '../../core/database/index.ts';
import { sha256_file } from '../server_state/checksums.ts';

if (!parentPort || typeof workerData?.source !== 'string')
  throw new Error('Expected a database path');
if (workerData.job === 'digest') parentPort.postMessage(await sha256_file(workerData.source));
else {
  verifyDatabaseIntegrity(workerData.source);
  parentPort.postMessage('ok');
}
