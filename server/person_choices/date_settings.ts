import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { FIRST_DATE_SETTINGS, type DateSettings } from '../shared/dates.ts';
import type { Person } from '../shared/identity.ts';
import type { PersonChoices } from './index.ts';

/** A part that must hear a new time zone hands `person_choices` a listener with this name. */
export const TIME_ZONE = 'time_zone' satisfies keyof DateSettings;
const NAMES = Object.keys(FIRST_DATE_SETTINGS) as (keyof DateSettings)[];

export function read_date_settings(
  choices: PersonChoices,
  sql: ReadSql,
  person: Person,
): DateSettings {
  const chosen = NAMES.map((name) => [
    name,
    choices.read(sql, person, name) ?? FIRST_DATE_SETTINGS[name],
  ]);
  return Object.fromEntries(chosen) as DateSettings;
}

const BODY = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    first_day: { enum: ['monday', 'sunday'] },
    hours: { enum: [12, 24] },
    time_zone: { type: 'string' },
  },
} as const;

/** The server takes only a zone that it can count with. */
function check_time_zone(time_zone: string): void {
  try {
    new Intl.DateTimeFormat('en', { timeZone: time_zone });
  } catch {
    throw new PlannerError('validation', `There is no time zone "${time_zone}"`);
  }
}

export function date_settings_routes(choices: PersonChoices): FastifyPluginAsync<AreaServices> {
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
      return services.database.read((sql) => read_date_settings(choices, sql, person));
    });
    app.patch<{ Body: Partial<DateSettings> }>(
      '/date-settings',
      { schema: { body: BODY } },
      (request) => {
        require_user_rights(services, request, 'Only the User or The Boss can change this.');
        const person = person_of(request);
        const { body } = request;
        if (body.time_zone) check_time_zone(body.time_zone);
        return services.database.write((tx) => {
          for (const name of NAMES) {
            const value = body[name];
            if (value !== undefined) choices.write(tx, person, name, value);
          }
          return read_date_settings(choices, tx, person);
        });
      },
    );
  };
}
