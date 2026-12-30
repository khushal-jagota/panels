/** What an MCP address tells: whether it can hold a key, and the one-way fingerprint of its login. */
import { createHash } from 'node:crypto';
import { SIGN_IN_ADDRESSES } from './catalog/sign_in_addresses.ts';
import type { HeaderCopyEntry } from './found_contracts.ts';

/** A list of words, because a random key can also be short lowercase letters. */
const PLAIN_PATH_SEGMENT =
  /^(?:mcp|sse|http|https|stream|streamable|message|messages|api|server|servers|public|remote|hosted|gateway|connect|tools|rpc|rest|v[0-9]{1,2})$/;
const without_end_slash = (url: URL): string => url.origin + url.pathname.replace(/\/+$/, '');
const CATALOG_ADDRESSES = new Set(
  Object.values(SIGN_IN_ADDRESSES).map((address) => without_end_slash(new URL(address))),
);

/** An address is plain only if our catalog has it, or if its path has nothing but the listed words. */
export function url_needs_sealing(url: URL): boolean {
  if (url.search || url.hash || url.username || url.password) return true;
  if (CATALOG_ADDRESSES.has(without_end_slash(url))) return false;
  return url.pathname
    .split('/')
    .filter(Boolean)
    .some((segment) => !PLAIN_PATH_SEGMENT.test(segment));
}

/** Two programs can write the same key in different forms, so both sides use the split header. */
export function compute_key_hash(
  endpoint: string,
  headers: readonly HeaderCopyEntry[],
  variables: readonly string[] = [],
): string {
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/\/+$/, '');
  const normalized_headers = headers
    .map(({ name, prefix, value }) =>
      JSON.stringify([name.toLowerCase(), prefix.trim().toLowerCase(), value]),
    )
    .sort();
  return createHash('sha256')
    .update(JSON.stringify(['rs-mcp-fp', url.href, normalized_headers, variables]))
    .digest('hex')
    .slice(0, 24);
}
