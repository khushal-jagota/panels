const HTTPS = String.raw`https?:\/\/(?:[^/@]+@)?(?:www\.)?github\.com(?::\d+)?\/`;
/** GitHub also takes SSH at ssh.github.com, for a network that closes port 22. */
const SSH = String.raw`ssh:\/\/(?:[^/@]+@)?(?:ssh\.)?github\.com(?::\d+)?\/|(?:[^/@:]+@)?(?:ssh\.)?github\.com:\/?`;
const ADDRESS = new RegExp(`^(?:${HTTPS}|${SSH})([\\w.-]+)\\/([\\w.-]+?)(?:\\.git)?\\/?$`, 'i');
/** `owner/name` of a github.com address in any form that Git takes, or null. */
export function github_repository(address: string): string | null {
  const match = ADDRESS.exec(address.trim());
  return match === null ? null : `${match[1]}/${match[2]}`;
}
/** Only HTTPS goes through the connection, and a login in the address would be there for each agent. */
export function connected_address(address: string): string {
  const repository = github_repository(address);
  return repository === null || address.startsWith('https://github.com/')
    ? address
    : `https://github.com/${repository}.git`;
}
/** One name for one repository: GitHub ignores the case. */
export function same_repository(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
