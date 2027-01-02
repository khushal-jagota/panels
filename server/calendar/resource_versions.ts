import type { FastifyRequest } from 'fastify';
import { request_identity } from '../core/authority/identity.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { connected_calendars } from './data/accounts.ts';
import type { Events } from './index.ts';
import { days_question, event_question } from './questions.ts';
import { read_days, read_event } from './reads/events.ts';
import { read_setup } from './reads/setup.ts';

/** Each answer about the calendar has one revision, so a screen asks again only after a change. */
export class CalendarResources implements ResourceProvider {
  private readonly events: Pick<Events, 'now'>;
  constructor(events: Pick<Events, 'now'>) {
    this.events = events;
  }
  capture(sql: ReadSql, request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (!key.startsWith('/api/calendar/')) return null;
    const { pathname, searchParams } = new URL(key, 'http://comparison.invalid');
    const now = this.events.now();
    const revision = String(
      sql.get<{ number: number }>('SELECT number FROM calendar_revision')?.number ?? 0,
    );
    // A sign-in and its end change an account, and nothing in the calendar.
    const accounts = () =>
      connected_calendars(sql)
        .map(({ account_id, state, name }) => `${account_id} ${state} ${name}`)
        .join();
    const { who } = request_identity(request, sql);
    const question = searchParams.get('question');
    // These answers move on with the clock, also when nobody changes an event.
    const minute = now.slice(0, 16);
    switch (pathname) {
      case '/api/calendar/setup':
        return { revision: `${revision} ${accounts()}`, read: () => read_setup(sql, who) };
      case '/api/calendar/days': {
        const asked = checked(() => days_question(question));
        if (!asked) return null;
        const moves = asked.dates === null || asked.not_over || asked.at_most !== undefined;
        return {
          revision: moves ? `${revision} ${minute}` : revision,
          read: () => read_days(sql, who, asked, now),
        };
      }
      case '/api/calendar/event': {
        const asked = checked(() => event_question(question));
        return (
          asked && {
            revision: asked.day === null ? `${revision} ${minute}` : revision,
            read: () => read_event(sql, who, asked, now),
          }
        );
      }
      default:
        return null;
    }
  }
}
function checked<T>(question: () => T): T | null {
  try {
    return question();
  } catch (error) {
    if (error instanceof PlannerError) return null;
    throw error;
  }
}
