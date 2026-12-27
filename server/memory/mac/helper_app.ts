import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { applicationRootFromEnvironment } from '../../core/config.ts';

export const HELPER_APP_NAME = 'GBrain Helper.app';
/** Beside the launcher in the package of a Mac. */
export const PACKAGED_HELPER_APP = `helper/${HELPER_APP_NAME}`;

/** Null on Linux, in a checkout and in a package without the app. */
export function packaged_helper_app(environment: NodeJS.ProcessEnv = process.env): string | null {
  const app = join(applicationRootFromEnvironment(environment), PACKAGED_HELPER_APP);
  return process.platform === 'darwin' && existsSync(app) ? app : null;
}
