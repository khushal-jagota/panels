/** The command that installs Git on the systems that we tried. A new one has no package lists yet. */
export function git_install_command(os_release: string): string | undefined {
  const id = /^ID="?([^"\n]*)"?$/m.exec(os_release)?.[1];
  return id === 'ubuntu' || id === 'debian' ? 'sudo apt update && sudo apt install git' : undefined;
}
