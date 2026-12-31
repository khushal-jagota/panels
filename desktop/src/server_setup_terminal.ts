// "Rather use a terminal?": one line that the person runs on the server, and the search for the
// home that it makes. The line carries this Mac's Tailscale account, so a server that signs in to
// another account is refused before it becomes a home.
import type { NewServerSearch } from './bridge';
import type { MacTailscale } from './mac_tailscale';
import { findTailscaleHomes } from './tailscale_homes';

/** Released with the app's own setup script. The link to this way shows only if it answers. */
export const SETUP_SCRIPT_URL = 'https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_server_setup.sh';

export function terminalCommand(mac: MacTailscale, timeZone: string): string {
  const options = ['--owner-login', mac.login, '--tailnet', mac.tailnet, '--time-zone', timeZone].map(quote).join(' ');
  // A new Debian has no sudo, and its root needs none. The shell then runs `sh` itself. The full
  // path passes an alias by, which `command -v sudo` prints as text.
  return `curl --proto '=https' -fsSL ${SETUP_SCRIPT_URL} | $(command -v /usr/bin/sudo) sh -s -- ${options}`;
}

function quote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface NewServerHost {
  /** This Mac's `tailscale status --json`. */
  status(): Promise<unknown>;
  /** Whether a Regular Staff home answers at the address. */
  answers(address: string): Promise<boolean>;
  /** Whether the home at the address takes this Mac's account as its owner. */
  owns(address: string): Promise<boolean>;
}

/** Finds the homes that came after `begin`. */
export class NewServerWatch {
  private before: { readonly command: string; readonly mac: MacTailscale; readonly homes: Set<string>; readonly devices: ReadonlySet<string> } | null = null;

  constructor(private readonly host: NewServerHost) {}

  /**
   * Remember what is there now. False when this Mac cannot see its devices now. The same
   * command, so the same Tailscale account, keeps its first memory until `end`: the server can
   * finish while the person is on another page.
   */
  async begin(command: string, mac: MacTailscale): Promise<boolean> {
    if (this.before?.command === command) return true;
    this.before = null;
    const search = await findTailscaleHomes(await this.host.status(), this.host.answers);
    if (search.kind !== 'searched' || search.account !== mac.login) return false;
    this.before = {
      command,
      mac,
      homes: new Set(search.homes.map((home) => home.address)),
      devices: new Set(mac.devices.map((name) => `https://${name}`)),
    };
    return true;
  }

  end(): void {
    this.before = null;
  }

  /**
   * `certain`: exactly one, on a device that is new too. An older device can be a home that was
   * asleep or restarted, so then the person chooses. `notMine` are homes that the person passed over.
   */
  async look(notMine: readonly string[] = []): Promise<NewServerSearch> {
    const { before } = this;
    if (!before) return { homes: [], certain: false };
    for (const address of notMine) before.homes.add(address);
    const search = await findTailscaleHomes(await this.host.status(), async (address) =>
      !before.homes.has(address) && await this.host.answers(address) && await this.host.owns(address));
    // The memory is about one account in one tailnet. Every home elsewhere would look new.
    const homes = search.kind === 'searched' && search.account === before.mac.login
      ? search.homes.filter((home) => home.address.toLowerCase().endsWith(`.${before.mac.tailnet}`)) : [];
    return { homes, certain: homes.length === 1 && !before.devices.has(homes[0]!.address.toLowerCase()) };
  }
}
