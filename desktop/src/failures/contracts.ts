import type { DesktopFailureName, FailureEvent } from '../../../server/failure_records/view_contracts';

// Only these keys can reach disk. Never derive a reason from exception text or a URL.
export const reasons = {
  check: ['update_failed', 'The Mac release check failed. Cause unknown.'],
  metadata: ['update_failed', 'The Mac release information was invalid.'],
  request: ['update_failed', 'The server refused the update request.'],
  status: ['update_failed', 'The update status request failed. Cause unknown.'],
  save: ['update_failed', 'The app could not save the update state.'],
  edits: ['update_failed', 'The app could not save edits for the update.'],
  download: ['update_failed', 'The Mac download failed. Cause unknown.'],
  checksum: ['update_failed', 'The Mac ZIP checksum did not match.'],
  verify: ['update_failed', 'The Mac package verification failed. Cause unknown.'],
  install: ['update_failed', 'The Mac install failed. Cause unknown.'],
  refused: ['update_failed', 'macOS did not accept the Mac update.'],
  restart: ['update_failed', 'The Mac restarted below the selected version. Cause unknown.'],
  interrupted: ['update_interrupted', 'The app quit before install.'],
  load: ['screen_open_failed', 'The workspace load failed. Cause unknown.'],
  timeout: ['screen_open_failed', 'The workspace missed its ready deadline. Cause unknown.'],
  crash: ['screen_open_failed', 'The workspace renderer crashed.'],
  memory: ['screen_open_failed', 'The workspace renderer ran out of memory.'],
  launch: ['screen_open_failed', 'The workspace renderer failed to start. Cause unknown.'],
} as const satisfies Record<string, readonly [DesktopFailureName, string]>;

export type Cause = keyof typeof reasons;
export type Report = (cause: Cause) => void;
export type DesktopFailure = FailureEvent<DesktopFailureName>;
