/**
 * The process that reads the MCP files. A read can wait for a question of macOS, for iCloud or for
 * a network folder, and a waiting thread would hold the exit of the whole service.
 */
import '../../../core/take_settings.ts';
import { scan_servers } from './discovery.ts';
import type { ReadReply, ReadRequest } from './reader.ts';

/** The next read can block this process, so a message must be out before it. */
const send = (reply: ReadReply): Promise<void> =>
  new Promise((resolve, reject) =>
    process.send!(reply, undefined, undefined, (error) => (error ? reject(error) : resolve())),
  );
process.once('disconnect', () => process.exit());
process.once('message', async ({ copy, ...request }: ReadRequest) => {
  try {
    for (const step of scan_servers(request)) {
      if (step.step !== 'server') await send(step);
      else if (copy === undefined) {
        const { secret: _, ...server } = step.server;
        await send({ step: 'server', server });
      } else if (step.server.id === copy) {
        await send(step);
        break;
      }
    }
    await send({ step: 'done' });
  } catch {
    // An error can hold text of a file, so it stays here. The parent sees that `done` is missing.
    process.exitCode = 1;
  }
  if (process.connected) process.disconnect!();
});
