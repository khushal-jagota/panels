import { expect, test } from 'vitest';
import { git_install_command } from './git_command.ts';

// Risk: a system that only resembles Ubuntu gets a command that nobody tried there.
test('only Ubuntu and Debian get a command that installs Git', () => {
  const command = 'sudo apt update && sudo apt install git';
  expect(git_install_command('NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\n')).toBe(command);
  expect(git_install_command('ID=debian\nID_LIKE=x\n')).toBe(command);
  expect(git_install_command('ID=linuxmint\nID_LIKE="ubuntu debian"\n')).toBeUndefined();
});
