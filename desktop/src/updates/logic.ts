import type { UpdateAttemptView } from '../../../server/environments/updates/view_contracts';
import { UpdateConnectionError, type AttemptProgress, type ConfirmedUpdate, type DesktopRelease, type DesktopServerStatus, type UpdateLifecycle } from './contracts';

export function desktopRelease(tag: string, draft: boolean, prerelease: boolean, platform: 'desktop' | 'linux' = 'desktop'): DesktopRelease | null {
  const prefix = platform + '-v';
  if (!tag.startsWith(prefix)) return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag.slice(prefix.length));
  if (!match || draft || prerelease) return null;
  const version = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  if (!version.every(Number.isSafeInteger)) return null;
  return { tag, version };
}

export function newestDesktopRelease(releases: readonly DesktopRelease[]): DesktopRelease | null {
  return releases.reduce<DesktopRelease | null>((newest, release) => {
    if (newest === null) return release;
    for (let index = 0; index < 3; index++) {
      const difference = release.version[index]! - newest.version[index]!;
      if (difference !== 0) return difference > 0 ? release : newest;
    }
    return newest;
  }, null);
}

export function installDelay(state: UpdateLifecycle, now: number, delay: number): number | null {
  if (!state.downloaded || state.noWindowSince === null) return null;
  return Math.max(0, state.noWindowSince + delay - now);
}

export function serverUpdateNotice(result: PromiseSettledResult<DesktopServerStatus | null>): string | null {
  if (result.status === 'rejected') return result.reason instanceof UpdateConnectionError
    ? 'Regular Staff cannot reach its server.' : 'Regular Staff could not read the server’s update status.';
  const status = result.value;
  switch (status?.state) {
    case 'up_to_date': return null;
    case 'check_unavailable': return ['The server could not check for updates.', status.detail].join(' ').trim();
    case 'updating': return 'The server update is in progress.';
    case 'failed': return ['The server update failed.', status.card?.detail ?? status.detail].join(' ').trim();
    case 'available': return status.card?.title ?? 'A server update is available.';
    default: return 'The server has no update check result yet.';
  }
}

/** What the server says about one attempt and the machines of its press, for a press on any device. */
export function attemptProgress(
  status: DesktopServerStatus, attempt: UpdateAttemptView, machines: Readonly<NonNullable<ConfirmedUpdate['server']>['machines']>,
): AttemptProgress {
  if (status.app_sha !== attempt.from_sha && status.app_sha !== attempt.to_sha) return { at: 'replaced' };
  if (attempt.state === 'failed') return { at: 'failed' };
  if (attempt.state !== 'done' || !status.writes_admitted || status.app_sha !== attempt.to_sha) return { at: 'server' };
  const rows = machines.map(machine => status.machines.find(row =>
    row.attempt_id === attempt.attempt_id && row.machine_id === machine.machine_id));
  const finished = rows.every((row, index) => row?.state === 'current' &&
    (!machines[index]!.target_build_id || row.build_id === machines[index]!.target_build_id));
  return finished ? { at: 'finished' } : { at: 'machines', rows };
}

export function installedAtLeast(installed: string, target: string): boolean {
  const current = desktopRelease(`desktop-v${installed}`, false, false);
  const required = desktopRelease(`desktop-v${target}`, false, false);
  return !!current && !!required && newestDesktopRelease([current, required]) === current;
}
