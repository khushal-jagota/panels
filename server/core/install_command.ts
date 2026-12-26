import { os_release_values } from '../environments/release/logic/host.ts';
import { SUPPORTED_PLATFORMS } from '../environments/updates/logic/runtime_contract.ts';

/** The package names that differ from the name of the program. */
const FEDORA_PACKAGES: Readonly<Record<string, string>> = { ffmpeg: 'ffmpeg-free' };

/** The command that installs a program on the systems that we tried. A new one has no package lists yet. */
export function linux_install_command(os_release: string, program: string): string | undefined {
  const release = os_release_values(os_release);
  if (release.ID === 'fedora') return `sudo dnf install ${FEDORA_PACKAGES[program] ?? program}`;
  const family = (release.ID_LIKE ?? '').split(/\s+/);
  const tested_base = SUPPORTED_PLATFORMS.some(
    ({ distribution, codename }) =>
      codename !== undefined &&
      family.includes(distribution) &&
      release[`${distribution.toUpperCase()}_CODENAME`] === codename,
  );
  return release.ID === 'ubuntu' || release.ID === 'debian' || tested_base
    ? `sudo apt update && sudo apt install ${program}`
    : undefined;
}
