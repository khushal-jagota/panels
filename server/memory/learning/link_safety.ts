/**
 * Safe public HTTP fetching for links the User sent.
 * Blocks local, private, CGNAT, link-local, metadata and Regular Staff addresses (IPv4 and IPv6)
 * on every connection and every redirect, pinning the verified IP to prevent DNS rebinding.
 */
import { lookup as dns_lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { brotliDecompress, gunzip, inflate } from 'node:zlib';
import { promisify } from 'node:util';

const gunzip_async = promisify(gunzip);
const inflate_async = promisify(inflate);
const brotli_async = promisify(brotliDecompress);

/** General client name only: sends no name, email, or project of the User. */
export const GENERAL_USER_AGENT = 'Mozilla/5.0 (compatible; LinkReader/1.0)';
export const DEFAULT_TIMEOUT_MS = 15_000;
/** Matches GBrain's standard file upload threshold (SIZE_THRESHOLD = 100 MB in files.ts). */
export const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 5;

function size_limit_reason(max_bytes: number): string {
  const mb = max_bytes / (1024 * 1024);
  const label = mb >= 1 ? `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB` : `${max_bytes} bytes`;
  return `file over size limit (${label})`;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const INTERNAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.localdomain',
  '.ts.net',
];

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}
export type LookupFn = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export interface PublicFetchOptions {
  readonly own_origin?: string | null;
  readonly timeout_ms?: number;
  readonly max_bytes?: number;
  readonly max_redirects?: number;
  readonly accept?: string;
  readonly signal?: AbortSignal;
  /** Test hook: resolve hostnames without real DNS. Still checked by `is_public_ip`. */
  readonly lookup?: LookupFn;
  /** Test hook: redirect a verified public IP to a local stand-in server socket. */
  readonly connect_override?: (address: string, family: 4 | 6) => ResolvedAddress;
}

export type PublicFetchResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly final_url: string;
      readonly content_type: string;
      readonly body: Buffer;
      readonly headers: Readonly<Record<string, string>>;
    }
  | {
      readonly ok: false;
      readonly kind: 'blocked' | 'login_wall' | 'timeout' | 'too_large' | 'error';
      readonly reason: string;
    };

/** Strips unmatched trailing punctuation while keeping balanced parentheses in paths. */
function trim_url_punctuation(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.at(-1);
    if (!last) break;
    if (/[.,;:!?'"”’>`]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' && count(url, '(') < count(url, ')')) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ']' && count(url, '[') < count(url, ']')) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === '}' && count(url, '{') < count(url, '}')) {
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return url;
}
const count = (text: string, ch: string) => text.split(ch).length - 1;

/** Extracts unique http(s) URLs from text, skipping credentialed or secret-redacted URLs. */
export function extract_urls(text: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    const raw = match[0];
    const after = text.slice(match.index! + raw.length, match.index! + raw.length + 12);
    if (
      raw.includes('[secret') ||
      raw.includes('[…]') ||
      (raw.endsWith('[secret') && after.startsWith(' removed]'))
    )
      continue;
    const cleaned = trim_url_punctuation(raw);
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (parsed.username || parsed.password) continue;
    parsed.hash = '';
    const normalized = parsed.href;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }
  return urls;
}

/** Parses dotted-quad IPv4 into 4 octets, or null if invalid. */
function parse_ipv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

export function is_public_ipv4(ip: string): boolean {
  const octets = parse_ipv4(ip);
  if (!octets) return false;
  const [a, b, c] = octets;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 (CGNAT / Tailscale)
  if (a === 127) return false; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return false; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
  return true;
}

/** Expands an IPv6 address (including mixed IPv4 tail) into 8 16-bit groups, or null. */
function parse_ipv6(raw: string): number[] | null {
  if (raw.includes('%')) return null; // Reject zone IDs (link-local scoped).
  let ip = raw.toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (isIP(ip) !== 6) return null;

  // Handle mixed IPv4 tail such as ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254.
  const last_colon = ip.lastIndexOf(':');
  const tail = ip.slice(last_colon + 1);
  if (tail.includes('.')) {
    const v4 = parse_ipv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    ip = `${ip.slice(0, last_colon + 1)}${hi}:${lo}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const full = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups = full.map((g) => parseInt(g, 16));
  return groups.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? groups : null;
}

const ipv4_from_groups = (hi: number, lo: number) =>
  `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

export function is_public_ipv6(ip: string): boolean {
  const g = parse_ipv6(ip);
  if (!g) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // ::/128 (unspecified) and ::1/128 (loopback)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 <= 1)
    return false;
  // ::ffff:0:0/96 (IPv4-mapped IPv6) — allow only when embedded IPv4 is public
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff)
    return is_public_ipv4(ipv4_from_groups(g6, g7));
  // ::/96 (deprecated IPv4-compatible)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return false;
  // 64:ff9b::/96 (NAT64 well-known prefix) — check embedded IPv4
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0)
    return is_public_ipv4(ipv4_from_groups(g6, g7));
  // 64:ff9b:1::/48 (NAT64 local-use)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return false;
  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return false;
  // 2001::/32 (Teredo), 2001:db8::/32 (documentation), 2001:10::/28, 2001:20::/28 (ORCHID)
  if (g0 === 0x2001) {
    if (g1 === 0 || g1 === 0x0db8) return false;
    if ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020) return false;
  }
  // 2002::/16 (6to4 — can embed private IPv4)
  if (g0 === 0x2002) return false;
  // fc00::/7 (Unique Local Addresses — includes Tailscale IPv6 and cloud IPv6 metadata)
  if ((g0 & 0xfe00) === 0xfc00) return false;
  // fe80::/10 (link-local) and fec0::/10 (deprecated site-local)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return false;
  // ff00::/8 (multicast)
  if ((g0 & 0xff00) === 0xff00) return false;
  // Only global unicast (2000::/3) is publicly routable on the Internet.
  if ((g0 & 0xe000) !== 0x2000) return false;
  return true;
}

export function is_public_ip(raw: string): boolean {
  const clean = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  const kind = isIP(clean);
  if (kind === 4) return is_public_ipv4(clean);
  if (kind === 6) return is_public_ipv6(clean);
  return false;
}

/** True when opening the URL could perform a one-click action (sign-in, invite, confirm, unsubscribe). */
const ACTION_PATH_SEGMENT_RE =
  /(?:^|\/)(?:magic[-_]?link|sign[-_]?in|signin|login|log[-_]?in|reset[-_]?password|forgot[-_]?password|verify(?:[-_]?email|[-_]?account|[-_]?address)?|email[-_]?verification|confirm(?:[-_]?email|[-_]?address|[-_]?account|[-_]?signup)?|activate(?:[-_]?account)?|invite|invitations?|accept[-_]?invite|join[-_]?team|unsubscribe|opt[-_]?out|approve|decline|revoke|cancel[-_]?subscription|delete[-_]?account)(?:\/|$)/i;
const ACTION_CALLBACK_RE = /(?:^|\/)(?:oauth2?|auth)\/callback(?:\/|$)/i;
const ACTION_QUERY_KEYS = new Set([
  'invite',
  'invitation',
  'invite_code',
  'invite_token',
  'confirm',
  'confirmation',
  'confirmation_token',
  'verify',
  'verification_token',
  'activate',
  'activation_token',
  'unsubscribe',
  'opt_out',
  'magic',
  'magic_token',
  'otp',
  'one_time_token',
  'reset_token',
  'oobcode',
]);
const ACTION_QUERY_VALUES =
  /^(?:confirm|verify|accept|approve|decline|revoke|unsubscribe|activate|delete|cancel)$/i;

export function is_action_url(url: URL): boolean {
  const path = url.pathname;
  if (ACTION_PATH_SEGMENT_RE.test(path) || ACTION_CALLBACK_RE.test(path)) return true;
  if (/(?:^|\/)callback(?:\/|$)/i.test(path) && url.search.length > 1) return true;
  for (const [key, value] of url.searchParams) {
    const lower = key.toLowerCase();
    if (ACTION_QUERY_KEYS.has(lower)) return true;
    if (lower === 'action' && ACTION_QUERY_VALUES.test(value.trim())) return true;
  }
  return false;
}

/** True when the URL points to this Regular Staff, localhost, a tailnet, or a non-public IP/host. */
export function is_internal_url(url: URL, own_origin?: string | null): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (url.username || url.password) return true;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (own_origin) {
    try {
      const own = new URL(own_origin);
      const own_host = own.hostname.toLowerCase().replace(/\.$/, '');
      if (host === own_host) return true;
    } catch {
      // Ignore malformed own_origin.
    }
  }
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (isIP(bare) !== 0) return !is_public_ip(bare);
  if (host === 'localhost' || INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix)))
    return true;
  // Single-label hostnames (such as "intranet" or "postgres") are local network names.
  if (!host.includes('.')) return true;
  return false;
}

async function resolve_public(
  hostname: string,
  lookup: LookupFn,
): Promise<
  { ok: true; target: ResolvedAddress } | { ok: false; kind: 'blocked' | 'error'; reason: string }
> {
  const bare =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const literal = isIP(bare);
  if (literal === 4 || literal === 6) {
    if (!is_public_ip(bare)) return { ok: false, kind: 'blocked', reason: 'non-public address' };
    return { ok: true, target: { address: bare, family: literal } };
  }
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await lookup(bare);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOTFOUND' || code === 'EAI_NONAME')
      return { ok: false, kind: 'error', reason: 'not found' };
    return { ok: false, kind: 'error', reason: 'network error' };
  }
  if (!addresses.length) return { ok: false, kind: 'error', reason: 'not found' };
  // Reject if ANY resolved record is non-public (prevents dual-homed / rebinding tricks).
  for (const addr of addresses) {
    if (!is_public_ip(addr.address))
      return { ok: false, kind: 'blocked', reason: 'non-public address' };
  }
  return { ok: true, target: addresses[0]! };
}

const default_lookup: LookupFn = async (hostname) => {
  const found = await dns_lookup(hostname, { all: true, verbatim: true });
  return found.map(({ address, family }) => ({
    address,
    family: family === 6 ? 6 : 4,
  }));
};

const LOGIN_REDIRECT_PATH_RE =
  /\/(?:login|signin|sign-in|log-in|accounts\/login|auth\/login|i\/flow\/login|session\/new|oauth\/authorize)(?:\/|$)/i;

/** True when a URL points to a login/sign-in page (used on redirects to report login wall without opening it). */
export function is_login_url(url: URL): boolean {
  return LOGIN_REDIRECT_PATH_RE.test(url.pathname);
}

async function decode_body(
  raw: Buffer,
  encoding: string | undefined,
  max_bytes: number,
): Promise<
  | { readonly ok: true; readonly body: Buffer }
  | { readonly ok: false; readonly kind: 'too_large' | 'error'; readonly reason: string }
> {
  const enc = (encoding ?? '').trim().toLowerCase();
  if (!enc || enc === 'identity') return { ok: true, body: raw };
  try {
    const out =
      enc === 'gzip' || enc === 'x-gzip'
        ? await gunzip_async(raw, { maxOutputLength: max_bytes + 1 })
        : enc === 'deflate'
          ? await inflate_async(raw, { maxOutputLength: max_bytes + 1 })
          : enc === 'br'
            ? await brotli_async(raw, { maxOutputLength: max_bytes + 1 })
            : raw;
    if (out.length > max_bytes) {
      return { ok: false, kind: 'too_large', reason: size_limit_reason(max_bytes) };
    }
    return { ok: true, body: out };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? '';
    const msg = error instanceof Error ? error.message : String(error);
    if (
      code === 'ERR_BUFFER_TOO_LARGE' ||
      code === 'ERR_OUT_OF_RANGE' ||
      /maxOutputLength|Cannot create a Buffer larger than/i.test(msg)
    ) {
      return { ok: false, kind: 'too_large', reason: size_limit_reason(max_bytes) };
    }
    return { ok: false, kind: 'error', reason: 'invalid compressed response' };
  }
}

function request_once(
  url: URL,
  target: ResolvedAddress,
  options: {
    readonly deadline_ms: number;
    readonly max_bytes: number;
    readonly accept: string;
    readonly signal?: AbortSignal;
    readonly connect_override?: (address: string, family: 4 | 6) => ResolvedAddress;
  },
): Promise<
  | {
      readonly ok: true;
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Buffer;
    }
  | {
      readonly ok: false;
      readonly kind: 'timeout' | 'too_large' | 'error';
      readonly reason: string;
    }
> {
  return new Promise((resolve) => {
    const remaining = options.deadline_ms - Date.now();
    if (remaining <= 0 || options.signal?.aborted) {
      resolve({ ok: false, kind: 'timeout', reason: 'timeout' });
      return;
    }
    let settled = false;
    const finish = (
      result:
        | {
            readonly ok: true;
            readonly status: number;
            readonly headers: Readonly<Record<string, string>>;
            readonly body: Buffer;
          }
        | {
            readonly ok: false;
            readonly kind: 'timeout' | 'too_large' | 'error';
            readonly reason: string;
          },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', on_abort);
      resolve(result);
    };

    const connect_target = options.connect_override
      ? options.connect_override(target.address, target.family)
      : target;
    const pinned_lookup: http.RequestOptions['lookup'] = (_host, lookup_opts, cb) => {
      if (typeof lookup_opts === 'object' && lookup_opts?.all) {
        cb(null, [{ address: connect_target.address, family: connect_target.family }]);
      } else {
        cb(null, connect_target.address, connect_target.family);
      }
    };

    const is_https = url.protocol === 'https:';
    const request_module = is_https ? https : http;
    const req = request_module.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (is_https ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        lookup: pinned_lookup,
        ...(is_https ? { servername: url.hostname } : {}),
        headers: {
          Host: url.host,
          'User-Agent': GENERAL_USER_AGENT,
          Accept: options.accept,
          'Accept-Language': 'en-US,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
          Connection: 'close',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === 'string') headers[k.toLowerCase()] = v;
          else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(', ');
        }
        if (REDIRECT_STATUSES.has(status) && headers.location) {
          finish({ ok: true, status, headers, body: Buffer.alloc(0) });
          res.destroy();
          req.destroy();
          return;
        }
        const declared = Number(headers['content-length']);
        if (Number.isFinite(declared) && declared > options.max_bytes) {
          res.destroy();
          req.destroy();
          finish({ ok: false, kind: 'too_large', reason: size_limit_reason(options.max_bytes) });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > options.max_bytes) {
            res.destroy();
            req.destroy();
            finish({ ok: false, kind: 'too_large', reason: size_limit_reason(options.max_bytes) });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          void decode_body(
            Buffer.concat(chunks),
            headers['content-encoding'],
            options.max_bytes,
          ).then((decoded) => {
            if (!decoded.ok) {
              finish(decoded);
            } else {
              finish({ ok: true, status, headers, body: decoded.body });
            }
          });
        });
        res.on('error', () => {
          finish({ ok: false, kind: 'error', reason: 'network error' });
        });
      },
    );

    const on_abort = () => {
      req.destroy();
      finish({ ok: false, kind: 'timeout', reason: 'timeout' });
    };
    options.signal?.addEventListener('abort', on_abort, { once: true });
    const timer = setTimeout(() => {
      req.destroy();
      finish({ ok: false, kind: 'timeout', reason: 'timeout' });
    }, remaining);
    timer.unref();

    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
        finish({ ok: false, kind: 'timeout', reason: 'timeout' });
      } else {
        finish({ ok: false, kind: 'error', reason: 'network error' });
      }
    });
    req.end();
  });
}

/** Fetches a public http(s) URL, checking address safety on every connection and redirect. */
export async function fetch_public(
  raw_url: string,
  options: PublicFetchOptions = {},
): Promise<PublicFetchResult> {
  const timeout_ms = options.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const max_bytes = options.max_bytes ?? DEFAULT_MAX_BYTES;
  const max_redirects = options.max_redirects ?? DEFAULT_MAX_REDIRECTS;
  const accept =
    options.accept ?? 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.1';
  const lookup = options.lookup ?? default_lookup;
  const deadline_ms = Date.now() + timeout_ms;

  let current: URL;
  try {
    current = new URL(raw_url);
  } catch {
    return { ok: false, kind: 'blocked', reason: 'invalid url' };
  }

  for (let hop = 0; hop <= max_redirects; hop++) {
    if (is_internal_url(current, options.own_origin)) {
      return { ok: false, kind: 'blocked', reason: 'internal address' };
    }
    const resolved = await resolve_public(current.hostname, lookup);
    if (!resolved.ok) return resolved;

    const response = await request_once(current, resolved.target, {
      deadline_ms,
      max_bytes,
      accept,
      signal: options.signal,
      connect_override: options.connect_override,
    });
    if (!response.ok) return response;

    if (REDIRECT_STATUSES.has(response.status) && response.headers.location) {
      if (hop === max_redirects) {
        return { ok: false, kind: 'error', reason: 'too many redirects' };
      }
      let next: URL;
      try {
        next = new URL(response.headers.location, current);
      } catch {
        return { ok: false, kind: 'error', reason: 'invalid redirect' };
      }
      if (is_internal_url(next, options.own_origin)) {
        return { ok: false, kind: 'blocked', reason: 'internal address' };
      }
      if (is_login_url(next)) {
        return { ok: false, kind: 'login_wall', reason: 'login wall' };
      }
      if (is_action_url(next)) {
        return { ok: false, kind: 'blocked', reason: 'not opened (action link)' };
      }
      current = next;
      continue;
    }

    return {
      ok: true,
      status: response.status,
      final_url: current.href,
      content_type: response.headers['content-type'] ?? '',
      body: response.body,
      headers: response.headers,
    };
  }

  return { ok: false, kind: 'error', reason: 'too many redirects' };
}
