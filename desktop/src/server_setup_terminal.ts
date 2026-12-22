// "Rather use a terminal?": one line that the person runs on the server, and the search for the
// home that it makes. The line carries this Mac's Tailscale account, so a server that signs in to
// another account is refused before it becomes a home.
import type { NewServerSearch } from './bridge';
import type { MacTailscale } from './mac_tailscale';
import { findTailscaleHomes } from './tailscale_homes';

/** Released with the app's own setup script. The link to this way shows only if it answers. */
export const SETUP_SCRIPT_URL = 'https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_server_setup.sh';

export function terminalCommand(mac: MacTailscale, timeZone: string): string {
  const options = ['--owner-login', mac.login, '--tailnet', mac.tailnet, '--time-zone', timeZone].map(quote).join(' ');
  // A new Debian has no sudo, and its root needs none. The shell then runs `sh` itself.
  return `curl --proto '=https' -fsSL ${SETUP_SCRIPT_URL} | $(command -v sudo) sh -s -- ${options}`;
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
  private homes = new Set<string>();
  private asleep = new Set<string>();

  constructor(private readonly host: NewServerHost) {}

  /** Remember what is there now. `devices` are the names of the person's other devices. */
  async begin(devices: readonly string[]): Promise<void> {
    const status = await this.host.status();
    const search = await findTailscaleHomes(status, this.host.answers);
    this.homes = new Set(search.kind === 'searched' ? search.homes.map((home) => home.address) : []);
    const online = await findTailscaleHomes(status, async () => true);
    const awake = new Set(online.kind === 'searched' ? online.homes.map((home) => home.address) : []);
    this.asleep = new Set(devices.map((name) => `https://${name}`).filter((address) => !awake.has(address)));
  }

  /** `certain`: exactly one, and no older device that only woke up. Otherwise the person chooses. */
  async look(): Promise<NewServerSearch> {
    const search = await findTailscaleHomes(await this.host.status(), async (address) =>
      !this.homes.has(address) && await this.host.answers(address) && await this.host.owns(address));
    const homes = search.kind === 'searched' ? search.homes : [];
    return { homes, certain: homes.length === 1 && !this.asleep.has(homes[0]!.address) };
  }
}
