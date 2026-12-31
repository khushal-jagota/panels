/**
 * The settings of Regular Staff have the prefix `REGULAR_STAFF_`. Our code reads only that. Until
 * each installed copy knows it, a program gives both names to each program that it starts, and takes
 * both at its own start. So an old and a new version can start each other, and a script or a service
 * file of a person keeps working.
 *
 * A stamp tells which of two different values somebody changed after a program of ours wrote them.
 */
import { createHash } from 'node:crypto';

const NEWEST = 'REGULAR_STAFF_';
const STAMP = 'REGULAR_STAFF_SETTINGS_STAMP';
/** These had the other old prefix. */
const PANELS_SETTINGS = new Set([
  'COMMAND_CONTEXT',
  'HOME_SIGN_IN',
  'MACHINE_REQUESTER_PID',
  'MEMORY_PASS',
  'NPM_DEPENDENCY_CACHE',
  'PASS',
  'TAILSCALE_CLI',
  'WORKER_JOB',
  'WRITE_ID',
]);
const earlier_name = (name: string): string =>
  (PANELS_SETTINGS.has(name) ? 'PANELS_' : 'PLAN_') + name;

/** The name of a setting without its prefix. Null for a variable that is not ours. */
export function setting_name(variable: string): string | null {
  if (variable === STAMP) return null;
  if (variable.startsWith(NEWEST)) return variable.slice(NEWEST.length) || null;
  const [, prefix, name] = /^(PLAN|PANELS)_(.+)$/.exec(variable) ?? [];
  return name && (prefix === 'PANELS') === PANELS_SETTINGS.has(name) ? name : null;
}
/** Also the stamp. */
export const is_setting = (variable: string): boolean =>
  variable === STAMP || setting_name(variable) !== null;
export const newest_setting = (variable: string): string => {
  const name = setting_name(variable);
  return name === null ? variable : NEWEST + name;
};

const mark = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 12);

function stamped(environment: Readonly<NodeJS.ProcessEnv>): Map<string, string> {
  const pairs = (environment[STAMP] ?? '').split(',').filter(Boolean);
  return new Map(pairs.map((pair) => pair.split('=') as [string, string]));
}

/** Changes the variables in place. */
export function take_both_setting_names(environment: NodeJS.ProcessEnv): void {
  const marks = stamped(environment);
  const names = new Set(marks.keys());
  for (const variable of Object.keys(environment)) {
    const name = setting_name(variable);
    if (name !== null) names.add(name);
  }
  const next: string[] = [];
  for (const name of names) {
    const newest = environment[NEWEST + name],
      earlier = environment[earlier_name(name)];
    const was = marks.get(name);
    const newest_stands = was !== undefined && newest !== undefined && mark(newest) === was;
    // Only a stamped setting can be removed under one of its names.
    const value =
      newest === earlier || newest_stands
        ? earlier
        : was === undefined
          ? (newest ?? earlier)
          : newest;
    for (const variable of [NEWEST + name, earlier_name(name)])
      if (value === undefined) delete environment[variable];
      else environment[variable] = value;
    if (value !== undefined) next.push(`${name}=${mark(value)}`);
  }
  if (next.length) environment[STAMP] = next.sort().join(',');
  else delete environment[STAMP];
}
export function with_both_setting_names<T extends Readonly<NodeJS.ProcessEnv>>(environment: T): T {
  const both = { ...environment };
  take_both_setting_names(both);
  return both;
}
