/** Earlier homes, apps and machines know only the second start of a header name. */
const NEWEST = 'x-regular-staff-';
const EARLIER = 'x-panels-';
const earlierName = (name: string): string => EARLIER + name.slice(NEWEST.length);

/** Each of our headers under both names. A twin that is there already gets the newest value. */
export function bothNames<Value>(headers: Readonly<Record<string, Value>>): Record<string, Value> {
  const result: Record<string, Value> = {};
  const twins: Record<string, Value> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name] = value;
    if (name.toLowerCase().startsWith(NEWEST)) twins[earlierName(name)] = value;
  }
  for (const name of Object.keys(result))
    if (Object.keys(twins).some((twin) => twin === name.toLowerCase())) delete result[name];
  return { ...result, ...twins };
}

/** `name` is the newest name in small letters. */
export function eitherName<Value>(
  read: (name: string) => Value | null | undefined,
  name: string,
): Value | null | undefined {
  return read(name) ?? read(earlierName(name));
}

/** The newest name of a header that came in, or null if it has none. */
export function newestName(name: string): string | null {
  if (name.startsWith(EARLIER)) return NEWEST + name.slice(EARLIER.length);
  // Any of these says that the caller is not the owner.
  return name.startsWith('x-plan-') ? NEWEST + 'actor' : null;
}
