import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { startServer } from '../core/start.ts';
import type { ShutdownCompletion } from '../lifecycle/contracts.ts';
import { createDemoExposure } from './exposure.ts';
import { seedDemo } from './seed.ts';

export function demoConfig(instance: string, port: number, revision: string) {
  const config = loadConfig(join(instance, 'config.yaml'), {
    REGULAR_STAFF_DB_PATH: join(instance, 'planning.db'),
    REGULAR_STAFF_PORT: String(port),
    REGULAR_STAFF_APP_SHA: revision,
    REGULAR_STAFF_DISPATCH_ENABLED: '0',
    REGULAR_STAFF_NOTIFICATIONS_ENABLED: '0',
  });
  return { ...config, answers_to_any_name: true };
}

export function startDemoHome(
  config: ReturnType<typeof demoConfig>,
  onShutdownComplete?: ShutdownCompletion,
  now?: () => number,
  listenerFd?: number,
) {
  seedDemo(config.db_path);
  return startServer({
    config,
    httpExposure: createDemoExposure(now),
    listenerFd,
    onShutdownComplete,
  });
}
