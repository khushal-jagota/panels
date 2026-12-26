import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { linux_install_command } from './install_command.ts';

// Risk: a system that we never tried gets a command that does not work there.
test('only a tested system, or one that is built on it, gets a command that installs a program', () => {
  const systems = JSON.parse(
    readFileSync(
      new URL('../environments/release/testing/linux_systems.json', import.meta.url),
      'utf8',
    ),
  ) as { source: string; os_release: string[]; git_command: string | null }[];
  for (const { source, os_release, git_command } of systems)
    expect(linux_install_command(os_release.join('\n'), 'git'), source).toBe(
      git_command ?? undefined,
    );
  expect(linux_install_command('ID=debian\nID_LIKE=x\n', 'ffmpeg')).toBe(
    'sudo apt update && sudo apt install ffmpeg',
  );
  expect(linux_install_command('ID=fedora\n', 'ffmpeg')).toBe('sudo dnf install ffmpeg-free');
});
