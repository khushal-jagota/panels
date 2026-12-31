/** Oh My Pi loads this file for an added account. It imports nothing of ours. */
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

export default function (): void {
  const home = process.env.REGULAR_STAFF_OMP_REAL_HOME!;
  process.env.HOME = home;
  os.homedir = () => home;
  syncBuiltinESMExports();
}
