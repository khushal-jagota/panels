// The progress lines of scripts/panels_server_setup.sh, as events for a setup screen.
// These lines are the only contract between the script on the server and the Mac app.
import { SERVER_SETUP_SENTENCES, type ServerSetupResultName } from './server_setup_results';

export type ServerSetupStep =
  'signing-in' | 'checking' | 'installing' | 'tailscale' | 'serve' | 'signing-out';

export type ServerSetupEvent =
  | { readonly kind: 'step'; readonly step: ServerSetupStep }
  /** The person must open this address: Tailscale's sign-in, or turning on HTTPS for Serve. */
  | { readonly kind: 'open'; readonly purpose: 'sign-in' | 'https'; readonly address: string }
  /** Any other line the server printed, for a technical person who reads the details. */
  | { readonly kind: 'output'; readonly line: string };

/** What a line says. Only some lines are for the screen, and no address is checked yet. */
export type SetupLine =
  | ServerSetupEvent
  | { readonly kind: 'waiting' }
  | { readonly kind: 'home' | 'done'; readonly origin: string }
  | { readonly kind: 'refused'; readonly name: ServerSetupResultName; readonly sentence: string };

const REPORT_PREFIX = 'regular-staff-setup ';

/** One line of the script's output. The script's report() lines are the contract. */
export function readSetupLine(line: string): SetupLine {
  if (line.startsWith(REPORT_PREFIX)) {
    const [kind, first, ...rest] = line.slice(REPORT_PREFIX.length).split(' ');
    if (
      kind === 'step' &&
      (first === 'checking' || first === 'installing' || first === 'tailscale' || first === 'serve')
    )
      return { kind: 'step', step: first };
    if (kind === 'open' && (first === 'sign-in' || first === 'https') && rest[0])
      return { kind: 'open', purpose: first, address: rest[0] };
    if (kind === 'waiting') return { kind };
    if ((kind === 'home' || kind === 'done') && first) return { kind, origin: first };
    if (kind === 'refused' && first && first !== 'done' && Object.hasOwn(SERVER_SETUP_SENTENCES, first))
      return { kind, name: first as ServerSetupResultName, sentence: rest.join(' ') };
  }
  return { kind: 'output', line };
}

/** The address if it is a page of Tailscale, or of the login server that this Mac chose. */
export function safeTailscalePage(address: string, loginServer?: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const url = new URL(address);
  if (url.username || url.password) return undefined;
  const allowed = loginServer ? new URL(loginServer).origin : 'https://login.tailscale.com';
  return url.origin === allowed ? url.href : undefined;
}
