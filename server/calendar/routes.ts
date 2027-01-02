import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { read_answer } from '../database_readers/index.ts';
import type { ReadInput, ReadName } from '../database_readers/reads.ts';
import type { SetupChange } from '../shared/calendar.ts';
import type { By, Viewer } from '../things/index.ts';
import type { EventFile, Events } from './index.ts';
import { days_question, event_question, free_times_question, open_dates } from './questions.ts';

const id = { type: 'string', minLength: 1, maxLength: 200 } as const;
const text = { type: 'string', minLength: 1, maxLength: 1000 } as const;
const yes_or_no = { type: 'boolean' } as const;
const colour = {
  anyOf: [
    { type: 'null' },
    { type: 'string', pattern: '^(colour-([1-9]|1[0-6]|gold|steel)|#[0-9a-fA-F]{6})$' },
  ],
} as const;
const clock = { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' } as const;
const one = (is: string, properties: Record<string, object>) => ({
  if: { properties: { is: { const: is } } },
  then: {
    additionalProperties: false,
    required: Object.keys(properties),
    properties: { is: {}, ...properties },
  },
});
const CHOICES = {
  type: 'object',
  additionalProperties: false,
  properties: {
    new_event_calendar_id: { anyOf: [{ type: 'null' }, id] },
    ...{ new_event_has_call: yes_or_no, reminders_on: yes_or_no, shows_weekends: yes_or_no },
    working_hours: {
      type: 'object',
      additionalProperties: false,
      required: ['weekdays', 'from', 'until'],
      properties: {
        weekdays: {
          type: 'array',
          uniqueItems: true,
          items: { type: 'integer', minimum: 0, maximum: 6 },
        },
        ...{ from: clock, until: clock },
      },
    },
  },
} as const;
/** With `oneOf`, Fastify takes the fields away that the other forms do not know. */
const FORMS = [
  one('account_on', { account_id: id, on: yes_or_no }),
  one('account_colour', { account_id: id, colour }),
  one('calendar_colour', { calendar_id: id, colour }),
  one('shown', { calendar_ids: { type: 'array', maxItems: 500, items: id }, shown: yes_or_no }),
  one('counts_as_my_time', { calendar_id: id, counts: yes_or_no }),
  one('choices', { choices: CHOICES }),
  one('make', { account_id: id, name: text }),
  one('follow', { account_id: id, address: text }),
  one('rename', { calendar_id: id, name: text }),
  one('import', { calendar_id: id, file: { type: 'string' } }),
  one('share', {
    ...{ calendar_id: id, contact_address: text },
    access: { enum: ['nothing', 'busy_times', 'see', 'change', 'own'] },
  }),
  one('delete', { calendar_id: id }),
  one('stop_following', { calendar_id: id }),
];
const CHANGE = {
  type: 'object',
  required: ['is'],
  properties: { is: { enum: FORMS.map((form) => form.if.properties.is.const) } },
  allOf: FORMS,
};

/** `question` in the address holds the question as JSON, so that the cache of a screen can name it. */
export function create_calendar_routes(events: Events): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const viewer_of = (request: FastifyRequest): Viewer => services.identity(request).who;
    const by = (request: FastifyRequest): By => {
      const { who, for_whom } = services.identity(request);
      return { who, for_whom };
    };
    async function answer<Name extends ReadName>(
      reply: FastifyReply,
      name: Name,
      input: ReadInput<Name>,
    ): Promise<Buffer> {
      const gone = new AbortController();
      reply.raw.once('close', () => gone.abort());
      reply.type('application/json; charset=utf-8');
      return await read_answer(services, name, input, 'short', gone.signal);
    }
    type Asked = { Querystring: { question?: string } };
    app.get<Asked>('/calendar/days', async (request, reply) => {
      const question = days_question(request.query.question);
      const viewer = viewer_of(request);
      events.look_at(viewer, question);
      return answer(reply, 'calendar_days', { viewer, question, now: events.now() });
    });
    app.get<Asked>('/calendar/event', async (request, reply) => {
      const question = event_question(request.query.question);
      const viewer = viewer_of(request);
      return answer(reply, 'calendar_event', { viewer, question, now: events.now() });
    });
    app.get<Asked>('/calendar/event.ics', async (request, reply) => {
      const question = event_question(request.query.question);
      const body = await answer(reply, 'calendar_event_file', { question, now: events.now() });
      const file = JSON.parse(body.toString()) as EventFile | null;
      if (!file) throw new PlannerError('not_found', 'This event is not there any more.');
      return reply
        .type('text/calendar; charset=utf-8')
        .header(
          'content-disposition',
          `attachment; filename="event.ics"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        )
        .send(file.text);
    });
    app.get('/calendar/setup', async (request, reply) =>
      answer(reply, 'calendar_setup', { viewer: viewer_of(request) }),
    );
    app.post<{ Body: { change: SetupChange } }>(
      '/calendar/setup',
      {
        attachValidation: true,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['change'],
            properties: { change: CHANGE },
          },
        },
      },
      async (request) => {
        const wrong = request.validationError;
        if (wrong) throw new PlannerError('validation', wrong.message);
        return events.set_up(by(request), request.body.change);
      },
    );
    /** An open calendar calls this each minute, and once when it opens. It can name its dates. */
    app.post('/calendar/open', async (request) => {
      events.opened(by(request), open_dates(request.body));
      return { ok: true };
    });
    app.post('/calendar/free-times', async (request) =>
      events.free_times(viewer_of(request), free_times_question(request.body)),
    );
  };
}
