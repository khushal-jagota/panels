/** Client declarations describe versions. Authority still comes from the existing boundary. */
import { APP_SCHEMES } from '../shared/appAddress.ts';
import type { ClientIdentity, ClientKind } from './contracts.ts';
const kinds = new Set<ClientKind>(['ios', 'desktop', 'browser', 'machine', 'cli']);
const numeric_fields = [
  'build',
  'bridge_version',
  'protocol_version',
  'outbox_format',
  'failure_records_version',
  'closed_pages',
  'page_links',
] as const;

/** The middleware already checked the header. It names the caller and grants nothing. */
export function declared_client(header: string | string[] | undefined): ClientIdentity | null {
  return header === undefined ? null : parse_client_identity([header].flat());
}

export function parse_client_identity(
  headers: readonly string[] | undefined,
): ClientIdentity | null {
  if (headers === undefined) return null;
  if (headers.length !== 1 || headers[0]!.length > 2048)
    throw new Error('Send one client identity header of at most 2048 characters.');
  let value: unknown;
  try {
    value = JSON.parse(headers[0]!);
  } catch {
    throw new Error('The client identity header must contain a JSON object.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('The client identity header must contain a JSON object.');
  const identity = value as Record<string, unknown>;
  if (
    !kinds.has(identity.kind as ClientKind) ||
    typeof identity.device_id !== 'string' ||
    !/^[A-Za-z0-9_.:-]{1,128}$/.test(identity.device_id) ||
    typeof identity.version !== 'string' ||
    !identity.version.trim() ||
    identity.version.length > 128
  )
    throw new Error('Client identity requires kind, device_id, and version.');
  const name = typeof identity.name === 'string' ? identity.name.trim() : undefined;
  if (identity.name !== undefined && (!name || Array.from(name).length > 80))
    throw new Error('Client identity name must contain 1 to 80 characters.');
  for (const field of numeric_fields) {
    const number = identity[field];
    if (number !== undefined && (!Number.isSafeInteger(number) || (number as number) < 0))
      throw new Error(`Client identity ${field} must be a nonnegative integer.`);
  }
  const scheme = APP_SCHEMES.find((one) => one === identity.address_scheme);
  // Keep only the version facts in the contract, not arbitrary caller data.
  return {
    kind: identity.kind as ClientKind,
    device_id: identity.device_id,
    version: identity.version,
    ...(name === undefined ? {} : { name }),
    ...(scheme === undefined ? {} : { address_scheme: scheme }),
    ...Object.fromEntries(
      numeric_fields
        .filter((field) => identity[field] !== undefined)
        .map((field) => [field, identity[field]]),
    ),
  };
}
