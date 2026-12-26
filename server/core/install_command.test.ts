import { expect, test } from 'vitest';
import { linux_install_command } from './install_command.ts';

// Risk: a system that only resembles Ubuntu gets a command that nobody tried there.
test('only Ubuntu and Debian get a command that installs a program', () => {
  const command = 'sudo apt update && sudo apt install git';
  expect(linux_install_command('NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\n', 'git')).toBe(
    command,
  );
  expect(linux_install_command('ID=debian\nID_LIKE=x\n', 'ffmpeg')).toBe(
    'sudo apt update && sudo apt install ffmpeg',
  );
  expect(linux_install_command('ID=linuxmint\nID_LIKE="ubuntu debian"\n', 'git')).toBeUndefined();
});
