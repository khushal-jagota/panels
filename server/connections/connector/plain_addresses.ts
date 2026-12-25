/**
 * The connector puts the input of a tool into an address, and `URL` then takes parts away or finds
 * another host. The name that the person allowed says nothing about that address, so none goes out.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { path_has_dots } from '../../core/http/path_dots.ts';

/** What one call wanted to send. */
export interface AddressCall {
  /** Texts of the input that can change how an address is read. */
  readonly input: readonly string[];
  /** Addresses that the input moved. */
  readonly moved: Set<string>;
  /** A service names the next address in a redirect. */
  readonly redirects: Set<string>;
  refused: boolean;
}
export class AddressRefused extends TypeError {}

const calls = new AsyncLocalStorage<AddressCall>();
export const address_call = (body: string | null): AddressCall => ({
  input: texts_of(body),
  moved: new Set(),
  redirects: new Set(),
  refused: false,
});

/** `URL` leaves these out of an address without a word. */
const as_read = (text: string): string => text.trim().replace(/[\t\n\r]/g, '');
function texts_of(body: string | null): string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      const text = as_read(value);
      if (/[/\\?#@:.。．｡%]/.test(text)) found.add(text).add(encodeURI(text.toWellFormed()));
    } else if (typeof value === 'object' && value !== null) Object.values(value).forEach(visit);
  };
  try {
    visit(body === null ? null : JSON.parse(body));
  } catch {
    // The connector refuses this body itself.
  }
  return [...found];
}

// `URL` reads each of these, and an encoded one, as a dot in a host name.
const DOT = /[.。．｡%]/;
// The endings of the services of the connector.
const FULL_NAME = new RegExp(
  `\\.(?:${
    'com io ai co net org dev app cn cloud gov eu us so sh me tech to uk in markets fi cc br pro eco ' +
    'ca space id au jp ly chat ru il rocks live am pl do ch sg de xyz build one is run vip bible ms ' +
    'hk vc be art hr icu fyi vn th ph my website cool services tools software training estate sa ae ' +
    'nl help email social tv st house rest ht gy'
  })$`.replaceAll(' ', '|'),
  'i',
);
/** The connector wrote a full host name, and `value` directly after it makes another one. */
function changes_host(before: string, value: string, rest: string): boolean {
  if (value.includes('@') || /^:\d/.test(value)) return true;
  if (!DOT.test(value) || !/^(?::\d*)?(?:[/\\?#]|$)/.test(rest)) return false;
  // `.com` after `api.service` is the usual end of a name.
  const adds_labels = DOT.test(value[0]!) && DOT.test(value.slice(1)) && before.includes('.');
  return adds_labels || FULL_NAME.test(before);
}

const START = /^[a-z][a-z\d+.-]*:[/\\]*/i;
/** `text` is what the connector wrote, and `url` is what `URL` made of it. */
function is_moved({ input }: AddressCall, text: string, base: URL | null, url: URL): boolean {
  if (!/^https?:$/.test(url.protocol)) return false;
  const written = as_read(text);
  const start = (START.exec(written) ?? /^[/\\]{2,}/.exec(written))?.[0].length ?? 0;
  const host_length = start === 0 ? 0 : written.slice(start).search(/[/\\?#]|$/);
  const path_start = start + host_length;
  const path = /^[^?#]*/.exec(written.slice(path_start))![0];
  // Some services write `./` before the path to keep the path of the base.
  if (path_has_dots(base && start === 0 ? path.replace(/^\.\//, '') : path)) return true;
  const host = written.slice(start, path_start);
  if (base && base.origin !== url.origin && input.some((value) => value.includes(host)))
    return true;
  // The rest of the path becomes a query, or goes away.
  const path_end = path_start + path.length;
  return input.some((value) => {
    for (let at = written.indexOf(value); at >= 0; at = written.indexOf(value, at + 1)) {
      const rest = written.slice(at + value.length);
      if (at > 0 && at < path_start && at + value.length > path_start)
        // Such as `https://${value}.service.example/`.
        if (at > start || /^[.:-]/.test(rest)) return true;
      if (at > start && at < path_start && changes_host(written.slice(start, at), value, rest))
        return true;
      const is_whole = (at === 0 || at === path_start) && /^(?:$|[?&#])/.test(rest);
      // The connector itself wrote a question mark before `name=`.
      const is_own_query = value.endsWith('?') && /^[\w.[\]-]+=/.test(rest);
      const cut = value.search(/[?#]/);
      if (cut >= 0 && !is_whole && !is_own_query && at + cut === path_end) return true;
    }
    return false;
  });
}

const key_of = (url: URL): string => (url.origin + url.pathname).replace(/\/+$/, '');
function refuse_moved(call: AddressCall, url: URL): void {
  const key = key_of(url);
  for (const moved of call.moved)
    if (key === moved || key.startsWith(moved + '/')) {
      call.refused = true;
      throw new AddressRefused('The input moves the address of this request.');
    }
}
function look(text: string, base: URL | null, url: URL): void {
  const call = calls.getStore();
  if (!call || call.redirects.has(text)) return;
  // The connector reads each address one more time directly before it sends, also where it does not
  // use `fetch` of this process. A link in a text is read too, and nothing goes there.
  refuse_moved(call, url);
  if (is_moved(call, text, base, url)) call.moved.add(key_of(url));
}

const PlainURL = globalThis.URL;
function made(url: URL, [text, base]: readonly unknown[]): URL {
  if (calls.getStore()) look(String(text), base == null ? null : new PlainURL(String(base)), url);
  return url;
}
const WatchedURL: typeof URL = new Proxy(PlainURL, {
  construct: (target, args, new_target) =>
    made(
      Reflect.construct(target, args, new_target === WatchedURL ? target : new_target) as URL,
      args,
    ),
  get: (target, name) =>
    name === 'parse'
      ? (...args: unknown[]) => {
          const url = target.parse(...(args as [string, string?]));
          return url && made(url, args);
        }
      : (Reflect.get(target, name) as unknown),
});

/** Gives the way back, for a test. The connector takes `URL` at each use, so the order is free. */
export function watch_addresses(): () => void {
  const path = Object.getOwnPropertyDescriptor(PlainURL.prototype, 'pathname')!;
  Object.defineProperty(PlainURL.prototype, 'pathname', {
    ...path,
    set(this: URL, text: string) {
      path.set!.call(this, text);
      const call = calls.getStore();
      if (call && path_has_dots(String(text))) call.moved.add(key_of(this));
    },
  });
  globalThis.URL = WatchedURL;
  return () => {
    globalThis.URL = PlainURL;
    Object.defineProperty(PlainURL.prototype, 'pathname', path);
  };
}
export const with_plain_addresses = <T>(call: AddressCall, work: () => T): T =>
  calls.run(call, work);
/** For the `fetch` of the connector. A refused address throws. */
export async function send_to_plain_address(
  send: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
): Promise<Response> {
  const call = calls.getStore();
  if (!call) return await send(input, init);
  const url = new WatchedURL(input instanceof Request ? input.url : String(input));
  // This can be the first read of the address, and that one only remembers it.
  refuse_moved(call, url);
  const response = await send(input, init);
  const next = response.headers.get('location');
  if (next !== null) call.redirects.add(next);
  return response;
}
