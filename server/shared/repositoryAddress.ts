/** True for a password or a token in the address of a repository. A name alone is no secret. */
export function address_holds_a_login(address: string): boolean {
  const login = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)@([^/?#]*)/i.exec(address);
  return !!login && (login[1]!.includes(':') || /^https?:.*@github\.com$/i.test(login[0]));
}
