import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { FIRST_DATE_SETTINGS, type DateSettings, type SavedDateSettings } from '../shared/dates.ts';
import type { Person } from '../shared/identity.ts';
import { read_choice, write_choice } from './index.ts';

/**
 * Hears the new zone that counts for a person. It runs inside the write that changes the zone, so
 * what it saves goes in or out with it.
 */
export type TimeZoneListener = (
  tx: TransactionSql,
  person: Person,
  time_zone: string | null,
) => void;

const NAMES = Object.keys(FIRST_DATE_SETTINGS) as (keyof DateSettings)[];
const DEVICE_TIME_ZONE = 'device_time_zone' satisfies keyof SavedDateSettings;

export function read_date_settings(sql: ReadSql, person: Person): SavedDateSettings {
  const chosen = NAMES.map((name) => [
    name,
    read_choice(sql, person, name) ?? FIRST_DATE_SETTINGS[name],
  ]);
  return {
    ...(Object.fromEntries(chosen) as DateSettings),
    device_time_zone: read_choice(sql, person, DEVICE_TIME_ZONE) as string | null,
  };
}
/**
 * The zone that counts: the chosen one, or else the one of the device that this person used last.
 * Null until a device told its zone.
 */
export function time_zone_of(sql: ReadSql, person: Person): string | null {
  const { time_zone, device_time_zone } = read_date_settings(sql, person);
  return time_zone ?? device_time_zone;
}

const BODY = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    first_day: { enum: ['monday', 'sunday'] },
    hours: { enum: [12, 24] },
    time_zone: { type: ['string', 'null'] },
  },
} as const;
const DEVICE_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['time_zone'],
  properties: { time_zone: { type: 'string' } },
} as const;

/** The server takes only a zone that it can count with. */
function check_time_zone(time_zone: string): void {
  try {
    new Intl.DateTimeFormat('en', { timeZone: time_zone });
  } catch {
    throw new PlannerError('validation', `There is no time zone "${time_zone}"`);
  }
}

export function date_settings_routes(
  time_zone_listeners: readonly TimeZoneListener[],
): FastifyPluginAsync<AreaServices> {
  function save(
    tx: TransactionSql,
    person: Person,
    change: Partial<SavedDateSettings>,
  ): SavedDateSettings {
    const before = time_zone_of(tx, person);
    for (const name of [...NAMES, DEVICE_TIME_ZONE] as const) {
      const value = change[name];
      if (value !== undefined) write_choice(tx, person, name, value);
    }
    const after = time_zone_of(tx, person);
    if (after !== before) for (const hear of time_zone_listeners) hear(tx, person, after);
    return read_date_settings(tx, person);
  }
  return async (app, services) => {
    function person_of(request: FastifyRequest): Person {
      const { who, for_whom } = services.identity(request);
      const person = who.kind === 'person' ? who : for_whom;
      if (!person)
        throw new PlannerError('validation', 'Nobody knows whose date settings these are');
      return person;
    }
    app.get('/date-settings', (request) => {
      const person = person_of(request);
      return services.database.read((sql) => read_date_settings(sql, person));
    });
    app.patch<{ Body: Partial<DateSettings> }>(
      '/date-settings',
      { schema: { body: BODY } },
      (request) => {
        require_user_rights(services, request, 'Only the User or The Boss can change this.');
        const person = person_of(request);
        if (request.body.time_zone) check_time_zone(request.body.time_zone);
        return services.database.write((tx) => save(tx, person, request.body));
      },
    );
    app.put<{ Body: { time_zone: string } }>(
      '/date-settings/device-time-zone',
      { schema: { body: DEVICE_BODY } },
      (request) => {
        const { who } = services.identity(request);
        if (who.kind !== 'person')
          throw new PlannerError('agent_forbidden', 'Only a screen tells the zone of its device');
        const { time_zone } = request.body;
        check_time_zone(time_zone);
        return services.database.write((tx) => save(tx, who, { device_time_zone: time_zone }));
      },
    );
  };
}
