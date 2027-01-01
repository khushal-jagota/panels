import { join } from 'node:path';
import { shell_quote } from '../../conversation/worker_unit/logic.ts';
import { is_record } from '../../core/records.ts';
import { timezone } from '../../measures/logic/dates.ts';
import type { HomeInstallHost, HomeInstallRequest, HomeInstallSubmission } from '../contracts.ts';

export function request_text(value: Record<string, unknown>, name: string): string {
  const item = value[name];
  if (typeof item !== 'string' || !item || item.includes('\0'))
    throw new Error(`Invalid home installation field: ${name}`);
  return item;
}
export function request_root(value: Record<string, unknown>): string {
  const root = request_text(value, 'root');
  if (/[\x00-\x1f\x7f]/u.test(root))
    throw new Error('The installation root must not contain control characters');
  return root;
}
export function request_service(value: Record<string, unknown>): string {
  const service = request_text(value, 'service');
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.exec(service)?.[0] !== service)
    throw new Error('Use a valid service name');
  return service;
}
export function release_install_fields(
  value: Record<string, unknown>,
): Omit<HomeInstallRequest, 'isolated_providers' | 'skip_command_link'> {
  const port = value.port;
  if (!Number.isInteger(port) || typeof port !== 'number' || port < 1 || port > 65535)
    throw new Error('Use a port from 1 through 65535');
  const request = {
    root: request_root(value),
    service: request_service(value),
    port,
    archive: request_text(value, 'archive'),
    archive_sha256: request_text(value, 'archive_sha256'),
    revision: request_text(value, 'revision'),
  };
  if (/^[0-9a-f]{40}$/.exec(request.revision)?.[0] !== request.revision)
    throw new Error('The installation requires an exact release revision');
  if (/^[0-9a-f]{64}$/.exec(request.archive_sha256)?.[0] !== request.archive_sha256)
    throw new Error('The installation requires an archive SHA256');
  return request;
}
/** The bootstrap sends this same flat request to the sealed installer. */
export function home_install_request(value: unknown): HomeInstallSubmission {
  if (!is_record(value)) throw new Error('Home installation request must be an object');
  if (typeof value.isolated_providers !== 'boolean')
    throw new Error('isolated_providers must be a boolean');
  if (value.skip_command_link !== undefined && typeof value.skip_command_link !== 'boolean')
    throw new Error('skip_command_link must be a boolean');
  if (value.remove_unfinished !== undefined && typeof value.remove_unfinished !== 'boolean')
    throw new Error('remove_unfinished must be a boolean');
  const owner_time_zone =
    value.owner_time_zone === undefined
      ? timezone(Intl.DateTimeFormat().resolvedOptions().timeZone)
      : timezone(request_text(value, 'owner_time_zone'));
  return {
    ...release_install_fields(value),
    owner_time_zone,
    skip_command_link: value.skip_command_link ?? false,
    isolated_providers: value.isolated_providers,
    ...(value.remove_unfinished === true && { remove_unfinished: true }),
  };
}
export function validate_home_host(
  request: Pick<HomeInstallRequest, 'service'>,
  host: HomeInstallHost,
): void {
  if (!(
    (host.system === 'linux' && host.architecture === 'x86_64') ||
    (host.system === 'darwin' && host.architecture === 'arm64')
  ))
    throw new Error('Use an Apple Silicon Mac or a Linux x86_64 machine');
  if (host.system === 'darwin' && !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(request.service))
    throw new Error('Use a valid launchd label');
}
/** What a later release writes, when its package has only the new name. */
export const later_home_command_wrapper = (root_path: string): string =>
  `#!/bin/sh\nexec ${shell_quote(join(root_path, 'app/bin/staff'))} "$@"\n`;
/** A wrapper, not a link: the app's own bin/panels finds its app from its own path. */
export function home_command_wrapper(
  root_path: string,
  command: 'panels' | 'staff' = 'panels',
): string {
  // It names the app folder, so it follows each update that swaps that folder.
  const name = command === 'staff' ? 'export PLAN_COMMAND_NAME=staff\n' : '';
  return `#!/bin/sh\n${name}exec ${shell_quote(join(root_path, 'app/bin/panels'))} "$@"\n`;
}
