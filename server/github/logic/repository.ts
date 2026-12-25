/** `owner/name` of a github.com address in any form that Git takes, or null. */
export function github_repository(address: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      address.trim(),
    );
  return match === null ? null : `${match[1]}/${match[2]}`;
}
/** One name for one repository: GitHub ignores the case. */
export function same_repository(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
