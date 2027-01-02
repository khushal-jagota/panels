import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import { schedule_name_key } from '../../schedules/logic/names.ts';
import { timing } from '../../schedules/logic/timing.ts';
import { SCRIPT_TEXT_BYTES, SHORTEST_TIMER_SECONDS } from '../../watches/configuration.ts';
import type { PackageConnection, PackageScript, PackageText } from '../contracts.ts';
import { is_plain_line } from './limits.ts';

function invalid(message: string): never {
  throw new PlannerError('validation', message);
}
function fields(raw: unknown, keys: string[]) {
  if (!is_record(raw)) return invalid('Supply an object for each part of the setup.');
  for (const key of Object.keys(raw))
    if (!keys.includes(key))
      invalid(`This version cannot use the part "${key}". A newer version can support this part.`);
  return raw;
}
function list(raw: unknown, place: string) {
  if (!Array.isArray(raw)) return invalid(`Supply a list for ${place}.`);
  return raw as unknown[];
}
function line(raw: unknown, place: string) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() !== raw || !is_plain_line(raw))
    return invalid(`Supply one line for ${place}.`);
  return raw;
}
function distinct(values: string[], place: string) {
  if (new Set(values).size !== values.length) invalid(`Remove duplicate names in ${place}.`);
  return values;
}
function schedule(raw: unknown): PackageScript['schedule'] {
  const value = fields(raw, ['every_minutes', 'times', 'daily', 'weekly', 'once']);
  if ('every_minutes' in value) {
    const n = value.every_minutes;
    if (
      Object.keys(value).length !== 1 ||
      typeof n !== 'number' ||
      !Number.isInteger(n) ||
      n * 60 < SHORTEST_TIMER_SECONDS ||
      !Number.isSafeInteger(n * 60 + Math.floor(Date.now() / 1000))
    )
      return invalid('Supply one interval in whole minutes.');
    return { every_minutes: n };
  }
  // The home supplies its own time zone at Hire.
  const { times, repeat } = timing({ ...value, zone: 'UTC' });
  return { times, ...repeat };
}
export function parse_setup(
  value: Record<string, unknown>,
  catalog: ReadonlySet<string>,
  draft = false,
) {
  function services(raw: unknown) {
    const ids = list(raw, 'services').map((item) => {
      const id = line(item, 'a service');
      if (!catalog.has(id)) invalid(`Choose a service from the catalog instead of "${id}".`);
      return id;
    });
    return distinct(ids, 'services');
  }
  const setup: Pick<PackageText, 'connections' | 'scripts'> = {};
  if ('connections' in value) {
    setup.connections = list(value.connections, 'connections').map((raw): PackageConnection => {
      const job = fields(raw, ['name', 'purpose', 'optional', 'services']);
      const name = line(job.name, 'the connection name');
      const choices = services(job.services);
      if (!choices.length) invalid(`Choose at least one service for ${name}.`);
      if (typeof job.optional !== 'boolean') return invalid('Say if the connection is optional.');
      return {
        name,
        purpose: line(job.purpose, 'the connection purpose'),
        optional: job.optional,
        services: choices,
      };
    });
    distinct(
      setup.connections.map((job) => job.name),
      'connections',
    );
  }
  if ('scripts' in value) {
    const jobs = new Map(setup.connections?.map((job) => [job.name, job]));
    setup.scripts = list(value.scripts, 'scripts').map((raw): PackageScript => {
      const script = fields(raw, [
        'name',
        'description',
        'source',
        'schedule',
        'reads',
        ...(draft ? ['omitted'] : []),
      ]);
      const name = line(script.name, 'the script name');
      if (name.includes('/') || name === '.' || name === '..') invalid('Use a valid script name.');
      if (
        typeof script.source !== 'string' ||
        !script.source.trim() ||
        Buffer.byteLength(script.source) > SCRIPT_TEXT_BYTES
      )
        return invalid(`Supply code for ${name} up to ${SCRIPT_TEXT_BYTES / 1024} KB.`);
      const reads = list(script.reads, 'reads').map((item) => {
        const read = fields(item, ['connection', 'services']);
        const connection = line(read.connection, 'the connection name');
        const choices = services(read.services);
        const job = jobs.get(connection);

        if (draft) return { connection, services: choices };
        if (!job) return invalid(`Add the connection ${connection} for ${name}.`);
        const missing = job.services.find((id) => !choices.includes(id));
        if (missing) invalid(`${name} cannot read ${missing} yet.`);
        return { connection, services: choices };
      });
      distinct(
        reads.map((read) => read.connection),
        'reads',
      );
      return {
        name,
        ...(script.omitted === true ? { omitted: true } : {}),
        description: line(script.description, 'the script description'),
        source: script.source,
        schedule: schedule(script.schedule),
        reads,
      };
    });
    distinct(
      setup.scripts.map((script) => schedule_name_key(script.name)),
      'scripts',
    );
  }
  return setup;
}
