// How a setup can end, each with one plain sentence that a screen can show.
// The setup script names some of these results itself, in its "fail <name>" lines.
import { words } from './this_computer/platform';
export const SERVER_SETUP_SENTENCES = {
  done: 'Regular Staff is ready on your server.',
  'not-visible-yet':
    `Regular Staff is ready on your server, but this ${words.computer} cannot see it yet. Wait a minute, then try again.`,

  // Before the setup starts on the server.
  'no-tailscale': `Open Tailscale on this ${words.computer} and sign in, then try again.`,
  unreachable: 'Your server did not answer. Check the address, wait a minute, then try again.',
  'changed-key': 'This may not be your server. Continue only if you reinstalled it.',
  'wrong-password': 'Your server did not accept this password.',
  'key-refused': `Your server did not accept a key from this ${words.computer}.`,
  'no-password-sign-in': 'Your server does not let anyone sign in with only a password.',
  'password-expired': 'Your server wants a new password first. Change it, then try again with the new one.',
  'not-an-administrator': 'This account cannot make changes on your server.',

  // What the server is, or already has. Nothing changed on it.
  unsupported: 'Your server cannot run Regular Staff. It needs a newer Linux system, for example Debian 13 or Ubuntu 24.04.',
  'too-small': 'Your server is too small for Regular Staff.',
  'home-exists': 'Regular Staff is already on this server. Nothing was changed.',
  'port-in-use': 'Another program on your server is in the way of Regular Staff.',
  'serve-in-use': 'Your server already shares something else through Tailscale. It was not replaced.',
  busy: 'Another setup is running on your server. Wait until it ends, then try again.',

  // While the setup runs. The next try continues from there.
  'other-account': `Your server is in a different Tailscale account than this ${words.computer}.`,
  'download-limit': "GitHub stopped the download, because your server's network asked too often. Try again in an hour.",
  'git-not-installed': 'Git could not be installed on your server. Try again in a few minutes.',
  'cron-not-installed': 'Cron could not be installed on your server. Try again in a few minutes.',
  'tailscale-not-installed': 'Tailscale could not be installed on your server. Try again in a few minutes.',
  'not-confirmed-in-time': 'The Tailscale page was not confirmed in time. Try again.',
  'home-not-running': 'Regular Staff is on your server, but it does not run.',
  'connection-lost': 'The connection to your server was lost. Try again to continue.',
  'unsafe-address': 'Your server sent an address that is not safe to open, so the setup stopped.',
  stopped: 'The setup stopped before it finished. Try again to continue.',
  canceled: 'The setup was canceled.',
  'still-running': `A setup may still be running on your server, because this ${words.computer} could not stop it.`,
} as const;

export type ServerSetupResultName = keyof typeof SERVER_SETUP_SENTENCES;

/** A server's key as the person saw it. A screen gives it back unchanged to accept it. */
export interface ShownServerKey {
  readonly address: string;
  /** OpenSSH's SHA256 form. */
  readonly fingerprint: string;
}

export interface ServerSetupResult {
  readonly name: ServerSetupResultName;
  readonly sentence: string;
  /** The home's address: always with `done`, and with `home-exists` if it is on this Mac's Tailscale. */
  readonly origin?: string;
  /** With `changed-key`: the key that the server showed. */
  readonly key?: ShownServerKey;
  /** The server's own words, for a technical person who reads the details. */
  readonly detail?: string;
}

/** Ends a setup from any depth. */
export class SetupEnd extends Error {
  readonly result: ServerSetupResult;

  constructor(name: ServerSetupResultName, more: Omit<ServerSetupResult, 'name' | 'sentence'> = {}) {
    super(name);
    // The script's sentence says which system or how much space, so it is the better one.
    const specific = name === 'unsupported' || name === 'too-small' ? more.detail : undefined;
    this.result = { name, sentence: specific || SERVER_SETUP_SENTENCES[name], ...more };
  }
}
