import { TICKET_ID_PATTERN } from '../../ticket_workspaces/ticket_id_pattern.ts';
import {
  is_private_chief_name,
  is_private_manager_name,
  is_private_ticket_name,
} from '../logic/paths.ts';
const ticket_id = new RegExp(`^${TICKET_ID_PATTERN}$`);
function split(href: string) {
  const match =
    /^(?:([a-zA-Z][a-zA-Z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(
      href,
    );
  if (!match) throw new Error('invalid URL');
  return {
    scheme: match[1]?.toLowerCase() ?? '',
    authority: match[2] ?? '',
    path: match[3] ?? '',
    query: match[4] ?? '',
  };
}
export function canonical_origin(value: string, default_scheme = ''): string | null {
  const p = split(value);
  if (!p.authority) return null;
  const authority = p.authority.slice(p.authority.lastIndexOf('@') + 1);
  let host: string, portText: string | undefined;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end < 0) throw new Error('invalid IPv6 URL');
    host = authority.slice(0, end + 1).toLowerCase();
    portText = authority.slice(end + 1).replace(/^:/, '') || undefined;
  } else {
    const parts = authority.split(':');
    if (parts.length > 2) throw new Error('invalid URL port');
    host = parts[0]!.toLowerCase();
    portText = parts[1];
  }
  if (!host) return null;
  const port = portText ? Number(portText) : null;
  if (port !== null && (!/^\d+$/.test(portText!) || port > 65535))
    throw new Error('invalid URL port');
  const scheme = p.scheme || default_scheme;
  return `${scheme ? scheme + ':' : ''}//${host}${port !== null && !((scheme === 'http' && port === 80) || (scheme === 'https' && port === 443)) ? ':' + port : ''}`;
}
export function managed_target_path(target: string): string {
  const parts = target.split('/');
  return decodeURIComponent(parts.slice(parts[2] === 'chief' ? 3 : 4).join('/'));
}
export function managed_href(href: string, origin: string): string | null {
  const hash = href.startsWith('/#') ? href.slice(1) : href;
  let kind: string, owner: string, path: string;
  if (hash.startsWith('#')) {
    const question = hash.indexOf('?');
    const route = question < 0 ? hash.slice(1) : hash.slice(1, question);
    const query = question < 0 ? '' : hash.slice(question + 1);
    if (route!.replace(/\/+$/, '') !== '/preview') return null;
    const params = new URLSearchParams(query);
    const source = params.get('source');
    kind =
      source === 'ticket'
        ? 'tickets'
        : source === 'manager' || source === 'sprint-item'
          ? 'managers'
          : source === 'chief'
            ? 'chief'
            : '';
    owner =
      kind === 'chief'
        ? ''
        : (params.get(
            kind === 'tickets' ? 'ticket' : source === 'sprint-item' ? 'item' : 'manager',
          ) ?? '');
    path = params.get('path') ?? '';
  } else {
    const p = split(href);
    if (p.scheme && !['http', 'https'].includes(p.scheme)) return null;
    if (p.authority && canonical_origin(href, split(origin).scheme) !== canonical_origin(origin))
      return null;
    if (/%(?![a-fA-F0-9]{2})/.test(p.path)) return null;
    const parts = p.path.split('/');
    const chief = parts[2] === 'chief';
    if (
      parts.length < (chief ? 4 : 5) ||
      parts[1] !== 'files' ||
      !['tickets', 'managers', 'sprint-items', 'chief'].includes(parts[2]!)
    )
      return null;
    kind = parts[2]!;
    try {
      owner = chief ? '' : decodeURIComponent(parts[3]!);
      path = decodeURIComponent(parts.slice(chief ? 3 : 4).join('/'));
    } catch {
      return null;
    }
  }
  if (kind === 'sprint-items') kind = 'managers';
  const expected =
    kind === 'tickets'
      ? ticket_id
      : kind === 'managers'
        ? /^(?:si|m)_[a-z0-9]+$/
        : kind === 'chief'
          ? /^$/
          : null;
  if (
    !expected?.test(owner) ||
    !path ||
    path.startsWith('/') ||
    path.includes('\\') ||
    /%(?:25|2e|2f|5c)/i.test(path) ||
    path.split('/').some((p) => ['', '.', '..'].includes(p))
  )
    return null;
  if (kind === 'tickets' && is_private_ticket_name(path.split('/')[0]!)) return null;
  if (kind === 'managers' && is_private_manager_name(path.split('/')[0]!)) return null;
  if (kind === 'chief' && is_private_chief_name(path.split('/')[0]!)) return null;
  return (
    `/files/${kind}/${owner ? owner + '/' : ''}` + path.split('/').map(encodeURIComponent).join('/')
  );
}
