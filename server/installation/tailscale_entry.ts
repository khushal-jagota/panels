/**
 * The address that Tailscale Serve gives to the port of a home. Only the entries that lead to this
 * port go. The person's Tailscale and every other entry stay.
 */
import { existsSync } from 'node:fs';
import { find_release_executable } from '../environments/release/process.ts';
import { is_record } from '../core/records.ts';
import { TAILSCALE_TOOLS } from '../machines/home_name.ts';
import type { LeftThing } from './contracts.ts';

/** Runs one Tailscale command. It never throws because of the program. */
export type TailscaleCommand = (
  argv: readonly string[],
) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

const NAME = 'The address in Tailscale';
export async function tailscale_tool(
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<string | null> {
  const stand_in = environment.REGULAR_STAFF_TAILSCALE_CLI;
  if (stand_in) return stand_in;
  return (
    TAILSCALE_TOOLS.find((path) => existsSync(path)) ??
    (await find_release_executable('tailscale', {
      PATH: `${environment.PATH ?? ''}:/usr/bin:/snap/bin`,
    }))
  );
}
const leads_to = (address: unknown, port: number): boolean =>
  typeof address === 'string' &&
  new RegExp(`^(?:[a-z+-]+://)?(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}(?:/|$)`).test(
    address,
  );
/** Any entry of the port, also one of an old name of the computer. */
function names_port(value: unknown, port: number): boolean {
  if (is_record(value)) return Object.values(value).some((inside) => names_port(inside, port));
  return leads_to(value, port);
}
/** The flags of each entry that leads to the port. */
export function entries_of(config: Record<string, unknown>, port: number): string[][] {
  const tcp = is_record(config.TCP) ? config.TCP : {};
  const found: string[][] = [];
  for (const [outside, handler] of Object.entries(tcp))
    if (is_record(handler) && leads_to(handler.TCPForward, port))
      found.push([`--${handler.TerminateTLS ? 'tls-terminated-tcp' : 'tcp'}=${outside}`]);
  for (const [host, site] of Object.entries(is_record(config.Web) ? config.Web : {})) {
    const outside = host.slice(host.lastIndexOf(':') + 1);
    const handler = tcp[outside];
    const kind = is_record(handler) && handler.HTTP === true ? 'http' : 'https';
    for (const [path, target] of Object.entries(
      is_record(site) && is_record(site.Handlers) ? site.Handlers : {},
    ))
      if (is_record(target) && leads_to(target.Proxy, port))
        found.push([`--${kind}=${outside}`, `--set-path=${path}`]);
  }
  // The same place of an old name of this computer has the same flags.
  return [...new Map(found.map((flags) => [flags.join(' '), flags])).values()];
}
export async function remove_tailscale_entries(
  tool: string,
  port: number,
  run: TailscaleCommand,
): Promise<LeftThing[]> {
  const read = async (): Promise<Record<string, unknown> | null> => {
    const { code, stdout } = await run([tool, 'serve', 'status', '--json']);
    if (code !== 0) return null;
    try {
      // Tailscale prints null when it shares nothing.
      const value: unknown = JSON.parse(stdout) ?? {};
      return is_record(value) ? value : null;
    } catch {
      return null;
    }
  };
  const unsure = {
    what: NAME,
    reason: `Not sure. Tailscale did not answer, so an entry for port ${port} can still be there. Look with: tailscale serve status`,
  };
  const before = await read();
  if (before === null) return [unsure];
  const entries = entries_of(before, port);
  for (const flags of entries) await run([tool, 'serve', ...flags, 'off']);
  if (!names_port(before, port)) return [];
  const after = await read();
  if (after === null) return [unsure];
  if (!names_port(after, port)) return [];
  const left = entries_of(after, port).map(
    (flags) => `sudo tailscale serve ${flags.join(' ')} off`,
  );
  return [
    {
      what: NAME,
      reason: `Tailscale did not take away the entry for port ${port}. ${left.length ? `This takes it away: ${left.join(' ; ')}` : 'Look with: tailscale serve status'}`,
    },
  ];
}
