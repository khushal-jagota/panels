/** The real reader, but a read in the folder `slow` waits until somebody writes to a named pipe. */
import '../../../core/take_settings.ts';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';

const real = fs.realpathSync.native;
process.once('message', ({ account_home }: { account_home: string }) => {
  appendFileSync(join(account_home, 'starts'), `${process.pid}\n`);
  fs.realpathSync.native = ((path: string) => {
    if (path.includes('/slow/')) readFileSync(join(account_home, 'pipe'));
    return real(path);
  }) as typeof real;
  syncBuiltinESMExports();
});
await import('../connections/read_main.ts');
