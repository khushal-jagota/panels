import { randomUUID } from 'node:crypto';
import { CHAT_EXPORTS } from '../drivers/built_in.ts';
import type { ChatSelection } from './chats.ts';
import type { VoiceNote } from './voice.ts';
import { file_part, requested_part } from '../files/routes.ts';
import { sendFile } from '../core/http/static.ts';
import { Transfers } from './transfers.ts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import {
  MAC_SOURCES,
  NIGHT_INTERVALS,
  SEARCH_SERVICES,
  SETUP_STEPS,
  type MacSource,
  type SearchKey,
  type WorkingTextChange,
} from './contracts.ts';
import type { Memory } from './memory.ts';
import type { MemoryService } from './service.ts';

/** Less than the limit of a live read. */
const WAIT_FOR_RESULT_MS = 10_000;
/** A machine repeats a read whose answer was lost, so a read result stays. */
const KEEP_RESULT_MS = 3_600_000;
const MODEL_SCHEMA = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['backend_key', 'model_id'],
  properties: { backend_key: { type: 'string' }, model_id: { type: ['string', 'null'] } },
} as const;
const SEARCH_KEY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['service', 'key'],
  properties: {
    service: { enum: Object.keys(SEARCH_SERVICES) },
    // A header holds the key, so it has no space and no other line.
    key: { type: 'string', pattern: '^[!-~]+$' },
  },
} as const;
const CHOICES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    only_my_taste: { type: 'boolean' },
    notes_model: MODEL_SCHEMA,
    memory_model: MODEL_SCHEMA,
    deep_model: MODEL_SCHEMA,
    subagent_model: MODEL_SCHEMA,
    days_between_nights: { type: 'integer', enum: [...NIGHT_INTERVALS] },
    time_zone: { type: 'string', minLength: 1 },
    brings_at_start: { type: 'boolean' },
    brings_with_messages: { type: 'boolean' },
    suggests_claims: { type: 'boolean' },
    publish_skills: { type: 'boolean' },
    publish_advisor: { type: 'boolean' },
    saves_during_chat: { type: 'boolean' },
    setup_step: { enum: [...SETUP_STEPS, null] },
    /** Absent keeps the saved key. Null removes it. */
    search_key: { ...SEARCH_KEY_SCHEMA, type: ['object', 'null'] },
  },
} as const;
const SOURCE_SCHEMA = {
  type: 'object',
  properties: { source: { type: 'string', enum: [...MAC_SOURCES] } },
} as const;
/** Null turns the source off. */
const MACHINE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['machine_id'],
  properties: { machine_id: { type: ['string', 'null'] } },
} as const;
const CHATS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['format', 'chats'],
  properties: {
    format: { enum: Object.values(CHAT_EXPORTS).map(({ format }) => format) },
    chats: {
      type: 'array',
      minItems: 1,
      items: { type: 'object', additionalProperties: true },
    },
    save: { type: 'boolean' },
  },
} as const;
const VOICE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'transcript'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    transcript: { type: 'string' },
    recording: {
      type: 'object',
      additionalProperties: false,
      required: ['audio', 'original', 'media_type'],
      properties: {
        audio: { type: 'string' },
        original: { type: 'string' },
        media_type: { type: 'string' },
      },
    },
  },
} as const;
const JUDGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['claims', 'accepted'],
  properties: {
    claims: { type: 'array', items: { type: 'integer' } },
    accepted: { type: 'boolean' },
  },
} as const;
const only = (name: string, value: object) => ({
  type: 'object',
  additionalProperties: false,
  required: [name],
  properties: { [name]: value },
});
const TEXT = { type: 'string', maxLength: 5000 } as const;
const WORKING_TEXT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'replaces'],
      properties: { text: TEXT, replaces: { type: 'string' } },
    },
    only('locked', { type: 'boolean' }),
    only('use', {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'reason'],
      properties: { text: { type: 'string' }, reason: { type: 'string' } },
    }),
    only('back_to', { type: 'integer' }),
  ],
} as const;
type ChoicesBody = Parameters<MemoryService['change']>[0] & {
  readonly search_key?: SearchKey | null;
};

export function create_memory_routes({
  front: memory,
  learning,
  working_text,
  past,
}: Memory): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const caller = (request: FastifyRequest) => services.identity(request).principal;
    const user_or_chief = (request: FastifyRequest) =>
      require_user_rights(services, request, 'Only the User or The Boss can do this');
    // What goes into the memory, what counts and what the staff follow is the choice of the User alone.
    const only_the_user = (request: FastifyRequest) => {
      const { kind } = caller(request);
      if (kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'Only the User can do this', {
          principal_kind: kind,
        });
    };
    const view = async () => ({
      ...(await memory.view()),
      learning: learning.view(),
      chat_exports: CHAT_EXPORTS,
      past: past?.view(),
    });
    app.get('/memory', view);
    app.get('/memory/past-work/:id', async (request) =>
      past!.report(caller(request), (request.params as { id: string }).id),
    );
    app.post(
      '/memory/chats',
      {
        schema: {
          body: CHATS_SCHEMA,
        },
      },
      async (request) => {
        user_or_chief(request);
        return memory.chats(request.body as ChatSelection);
      },
    );
    app.post(
      '/memory/voice',
      {
        schema: {
          body: VOICE_SCHEMA,
        },
      },
      async (request) => {
        user_or_chief(request);
        return memory.voice(request.body as VoiceNote);
      },
    );
    const parts_of_commands = new Transfers();
    const works = new Map<string, { result: Promise<object>; ended: number | null }>();
    app.post('/memory/parts', async (request) => {
      user_or_chief(request);
      const whole = parts_of_commands.receive(caller(request), request.body);
      if (!whole) return { received: true };
      const { voice, chats } = whole.files as { voice?: string; chats?: string };
      const body: unknown = JSON.parse(voice ?? chats ?? 'null');
      if (!request.validateInput(body, voice === undefined ? CHATS_SCHEMA : VOICE_SCHEMA))
        throw new PlannerError('validation', 'Send one voice note, or the chats of one export.');
      for (const [id, { ended }] of works)
        if (ended !== null && ended < Date.now() - KEEP_RESULT_MS) works.delete(id);
      const result: Promise<object> =
        voice === undefined ? memory.chats(body as ChatSelection) : memory.voice(body as VoiceNote);
      const work = { result, ended: null as number | null };
      const end = () => void (work.ended = Date.now());
      void result.then(end, end);
      const id = randomUUID();
      works.set(id, work);
      return { work: id };
    });
    // A call through a machine ends after minutes, and this work can take longer. So the command asks again.
    app.get('/memory/parts/:id', async (request) => {
      user_or_chief(request);
      const work = works.get((request.params as { id: string }).id);
      if (!work)
        throw new PlannerError(
          'not_found',
          'The home restarted before it had the result. Look in the memory, then try again.',
        );
      const { promise: waited, resolve } = Promise.withResolvers<null>();
      const timer = setTimeout(resolve, WAIT_FOR_RESULT_MS, null);
      try {
        const result = await Promise.race([work.result, waited]);
        return result ? { result } : { running: true };
      } finally {
        clearTimeout(timer);
      }
    });
    const transfers = new Transfers();
    app.post('/memory/past-work', async (request) => {
      const actor = caller(request);
      const input = transfers.receive(actor, request.body);
      return input ? past!.preview(input) : { received: true };
    });
    app.post('/memory/past-work/:id/:action', async (request) => {
      only_the_user(request);
      const { id, action } = request.params as { id: string; action: string };
      past!.decide(caller(request), id, action);
      return view();
    });
    app.get('/memory/tokens', async () => ({ tokens: await memory.tokens() }));
    app.put('/memory', { schema: { body: CHOICES_SCHEMA } }, async (request) => {
      user_or_chief(request);
      const { search_key, ...choices } = request.body as ChoicesBody;
      await memory.change(choices, search_key);
      return view();
    });
    app.post('/memory/search-key', { schema: { body: SEARCH_KEY_SCHEMA } }, async (request) => {
      user_or_chief(request);
      await memory.change({}, request.body as SearchKey);
      return view();
    });
    app.post('/memory/try-again', async (request) => {
      user_or_chief(request);
      memory.try_again();
      learning.try_again();
      return view();
    });
    app.post('/memory/learning/try-again', async (request) => {
      user_or_chief(request);
      learning.try_again();
      return view();
    });
    app.get('/memory/learning/not-used', async (request) => {
      user_or_chief(request);
      return { lessons: learning.not_used() };
    });
    app.get('/memory/working-text', (request) => {
      only_the_user(request);
      return working_text.read();
    });
    app.put('/memory/working-text', { schema: { body: WORKING_TEXT_SCHEMA } }, (request) => {
      only_the_user(request);
      working_text.change(request.body as WorkingTextChange);
      return working_text.read();
    });
    app.post('/memory/allow-removal', async (request) => {
      only_the_user(request);
      learning.allow_removal();
      return view();
    });
    app.get('/memory/claims', async () => ({ claims: memory.claims() }));
    app.post('/memory/claims/judge', { schema: { body: JUDGE_SCHEMA } }, async (request) => {
      only_the_user(request);
      const { claims, accepted } = request.body as { claims: number[]; accepted: boolean };
      memory.judge(claims, accepted);
      return { claims: memory.claims() };
    });
    app.put(
      '/memory/mac-sources/:source',
      { schema: { params: SOURCE_SCHEMA, body: MACHINE_SCHEMA } },
      async (request) => {
        only_the_user(request);
        const { source } = request.params as { source: MacSource };
        memory.connect(source, (request.body as { machine_id: string | null }).machine_id);
        return view();
      },
    );
    app.post(
      '/memory/mac-sources/:source/allow',
      { schema: { params: SOURCE_SCHEMA } },
      async (request) => {
        only_the_user(request);
        memory.allow((request.params as { source: MacSource }).source);
        return view();
      },
    );
    app.get('/memory/commands', async (request) => ({
      commands: await memory.commands(caller(request)),
    }));
    app.post('/memory/commands/:name', async (request) => {
      const { name } = request.params as { name: string };
      return memory.use(caller(request), name, request.body ?? {});
    });
  };
}

export function memory_files(memory: MemoryService): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get<{ Params: { '*': string } }>('/files/memory/*', async (request, reply) => {
      const name = request.params['*'];
      const path = await memory.original(services.identity(request).principal, name);
      const part = requested_part(request);
      if (part !== undefined) return file_part(path, part);
      reply
        .header('cache-control', 'private, no-store')
        .header('content-disposition', 'attachment; filename="' + name.split('/').at(-1) + '"');
      await sendFile(request, reply, path, { mime: 'application/octet-stream' });
      return reply;
    });
  };
}
