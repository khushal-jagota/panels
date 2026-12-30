import type {
  BackendProbeEnvironment,
  BackendUpdateResult,
  CommandOutcome,
} from '../conversation/snapshot/contracts.ts';
import { UPDATE_COMMAND_TIMEOUT_SECONDS } from '../conversation/snapshot/configuration.ts';
import { installer_failure, stopped_because } from '../conversation/snapshot/service.ts';
import type { AccountInstall } from '../drivers/core/account_install.ts';

const RELEASES = 'https://github.com/cli/cli/releases/download/v{version}';
const GH_INSTALL: AccountInstall = {
  kind: 'archive',
  version: {
    // Not api.github.com: it refuses after 60 requests an hour from one internet address.
    address: 'https://github.com/cli/cli/releases/latest',
    pattern: /\/releases\/tag\/v([\d.]+)$/,
    from: 'final_address',
  },
  platforms: { 'linux-x64': 'linux_amd64.tar.gz', 'darwin-arm64': 'macOS_arm64.zip' },
  archive: `${RELEASES}/gh_{version}_{platform}`,
  checksum: `${RELEASES}/gh_{version}_checksums.txt`,
  program: '{name}/bin/gh',
};

export async function install_gh(
  environment: BackendProbeEnvironment,
  signal?: AbortSignal,
): Promise<BackendUpdateResult> {
  const failed = (detail: string): BackendUpdateResult => ({
    outcome: 'failed',
    detail,
    output_tail: '',
  });
  if (environment.executable_path('gh') !== null)
    return { outcome: 'unchanged', detail: 'It is on this machine already.', output_tail: '' };
  if (!environment.install_bundled)
    return failed('Regular Staff cannot install gh on this machine.');
  let result: CommandOutcome;
  try {
    result = await environment.install_bundled('gh', GH_INSTALL, null, {
      timeout_seconds: UPDATE_COMMAND_TIMEOUT_SECONDS,
      signal,
    });
  } catch (error) {
    signal?.throwIfAborted();
    return failed(stopped_because('gh', error));
  }
  return result.exit_code === 0
    ? { outcome: 'succeeded', detail: 'Installed.', output_tail: '' }
    : failed(installer_failure(result));
}
