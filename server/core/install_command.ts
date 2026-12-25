/** The command that installs a program on the systems that we tried. A new one has no package lists yet. */
export function linux_install_command(os_release: string, program: string): string | undefined {
  const id = /^ID="?([^"\n]*)"?$/m.exec(os_release)?.[1];
  return id === 'ubuntu' || id === 'debian'
    ? `sudo apt update && sudo apt install ${program}`
    : undefined;
}
