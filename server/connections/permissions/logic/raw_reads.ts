/**
 * Requests outside the list of tools that only read, for a script with an approval for reading.
 * Nothing says so by itself, so a person who knows the service must add each one here. A `*` stands
 * for one part of the path.
 */
interface RawRead {
  method: 'GET' | 'POST';
  endpoint: string;
}
const RAW_READS: Readonly<Record<string, readonly RawRead[]>> = {};

export function is_raw_read(
  service: string,
  { method, endpoint, headers }: Readonly<Record<string, unknown>>,
  reads: Readonly<Record<string, readonly RawRead[]>> = RAW_READS,
): boolean {
  if (typeof method !== 'string' || typeof endpoint !== 'string') return false;
  // Some services take another method from a header.
  if (headers && Object.keys(headers).some((name) => /override/i.test(name))) return false;
  const parts = endpoint.split('/');
  return (Object.hasOwn(reads, service) ? reads[service]! : []).some((read) => {
    const wanted = read.endpoint.split('/');
    return (
      read.method === method.toUpperCase() &&
      wanted.length === parts.length &&
      wanted.every((part, index) =>
        part === '*' ? /^(?!\.+$)[\w.@=+-]+$/.test(parts[index]!) : part === parts[index],
      )
    );
  });
}
