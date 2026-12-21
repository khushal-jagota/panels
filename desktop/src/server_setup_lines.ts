// The progress lines of scripts/panels_server_setup.sh, as events for a setup screen.
// These lines are the only contract between the script on the server and the Mac app.

export type ServerSetupStep =
  'signing-in' | 'checking' | 'installing' | 'tailscale' | 'serve' | 'signing-out';

export type ServerSetupEvent =
  /** The server's host key, trusted on first use. OpenSSH's SHA256 form. */
  | { readonly kind: 'host-key'; readonly fingerprint: string }
  | { readonly kind: 'step'; readonly step: ServerSetupStep }
  /** The person must open this address: Tailscale's sign-in, or turning on HTTPS for Serve. */
  | { readonly kind: 'open'; readonly purpose: 'sign-in' | 'https'; readonly address: string }
  /** Any other line the server printed, for a technical person who reads the details. */
  | { readonly kind: 'output'; readonly line: string }
  | { readonly kind: 'done'; readonly origin: string };

const REPORT_PREFIX = 'regular-staff-setup ';

/** One line of the script's output as an event. The script's report() lines are the contract. */
export function setupLineEvent(line: string): ServerSetupEvent {
  if (line.startsWith(REPORT_PREFIX)) {
    const [kind, first, second] = line.slice(REPORT_PREFIX.length).split(' ');
    if (
      kind === 'step' &&
      (first === 'checking' || first === 'installing' || first === 'tailscale' || first === 'serve')
    )
      return { kind: 'step', step: first };
    if (kind === 'open' && (first === 'sign-in' || first === 'https') && second)
      return { kind: 'open', purpose: first, address: second };
    if (kind === 'done' && first) return { kind: 'done', origin: first };
  }
  return { kind: 'output', line };
}
