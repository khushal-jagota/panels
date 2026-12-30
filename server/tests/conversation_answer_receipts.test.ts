import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { OWNER } from '../core/contracts.ts';
import { Readable } from 'node:stream';
import { expect, test, vi } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import {
  BackendPermissionAsk,
  BackendUserInputRequest,
  PermissionAskRaised,
  UserInputRequested,
} from '../conversation/backends/contracts.ts';
import {
  ONLY_THE_USER_QUESTION,
  PermissionAskOption,
  UserInputAnswer,
  UserInputOption,
  UserInputQuestion,
} from '../conversation/events.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { createConversationRoutes } from '../conversation/routes.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import type { ConversationViewRuntime } from '../conversation/views/routes.ts';
import { create } from './ticket_fixture.ts';

// Risk: a lost response makes an answer land twice.
async function with_asks() {
  // A client reads its open question from the published attention.
  let producer: SignalPublicationCoordinator | undefined;
  const f = setup({
    database: { commitSteps: [(tx) => producer?.finalize_signal(tx)] },
    core: { save_attempt: (id, work, mutations) => producer!.save_attempt(id, work, mutations) },
  });
  producer = new SignalPublicationCoordinator({
    database: f.database,
    require_runtime_ownership: () => {},
  });
  producer.bind_runtime((id) => f.core.runtime_turn(id));
  producer.initialize();
  await f.start();
  await f.send();
  const child = await f.child;
  const raise = async (ask_id: string) => {
    await child.emit(
      new PermissionAskRaised({
        ask: new BackendPermissionAsk({
          ask_id,
          title: 'Permission',
          detail: null,
          options: [
            new PermissionAskOption({
              option_id: 'allow',
              label: 'Allow',
              option_kind: 'allow_once',
            }),
          ],
        }),
      }),
    );
    await child.flush_events();
    await f.core.wait_until_quiescent();
  };
  const answer_rows = () =>
    f.store
      .read_events_after('core', 0)
      .filter((row) => row.kind === 'permission_answered' || row.kind === 'user_input_answered');
  return { f, child, raise, answer_rows };
}

test('a repeat with the same operation ID returns the saved fate, and refusals save nothing', async () => {
  const { f, raise, answer_rows } = await with_asks();
  await raise('first');
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  expect(await f.core.answer_permission_ask('core', ask, 'allow', 'op-1')).toBe('applied');
  expect(await f.core.answer_permission_ask('core', ask, 'allow', 'op-1')).toBe('applied');
  expect(await f.core.answer_permission_ask('core', ask, 'allow')).toBe('refused');
  expect(answer_rows()).toHaveLength(1);
  expect(f.core.answer_receipt('core', 'op-1')).toBe('applied');
  // The backend can report an answered ask again. It must not open a second question.
  await raise('first');
  expect(f.core.runtime_turn('core')!.pending_permission_ask_ids.size).toBe(0);
  expect(
    f.store.read_events_after('core', 0).filter((row) => row.kind === 'permission_asked'),
  ).toHaveLength(1);
  await expect(f.core.answer_permission_ask('core', ask, 'deny', 'op-1')).rejects.toThrow(
    'operation_id already names a different answer',
  );
  expect(await f.core.answer_permission_ask('core', 'absent', 'allow', 'op-2')).toBe('refused');
  expect(f.core.answer_receipt('core', 'op-2')).toBeNull();
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

test('a repeat that arrives while the first answer is being written gets the same fate', async () => {
  const { f, child, raise, answer_rows } = await with_asks();
  await raise('first');
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  await child.configure('answer_permission_ask', { barrier: 'answer' });
  const first = f.core.answer_permission_ask('core', ask, 'allow', 'op-1');
  await child.wait_for_barrier('answer');
  const repeat = f.core.answer_permission_ask('core', ask, 'allow', 'op-1');
  await child.release('answer');
  expect(await Promise.all([first, repeat])).toEqual(['applied', 'applied']);
  expect(answer_rows()).toHaveLength(1);
  expect(
    (await child.inspect()).calls.filter((call) => call.command === 'answer_permission_ask'),
  ).toHaveLength(1);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

test('an answer applied as its turn ends keeps its receipt and returns applied', async () => {
  const { f, child, raise, answer_rows } = await with_asks();
  await raise('first');
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  await child.configure('answer_permission_ask', { barrier: 'answer' });
  const first = f.core.answer_permission_ask('core', ask, 'allow', 'op-1');
  await child.wait_for_barrier('answer');
  await child.finish();
  await vi.waitFor(() => expect(f.core.runtime_turn('core')).toBeNull());
  await child.release('answer');
  expect(await first).toBe('applied');
  expect(f.core.answer_receipt('core', 'op-1')).toBe('applied');
  expect(await f.core.answer_permission_ask('core', ask, 'allow', 'op-1')).toBe('applied');
  expect(answer_rows()).toHaveLength(1);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

test('a worker question repeat matches the saved answers whatever their order', async () => {
  const { f, child, answer_rows } = await with_asks();
  await child.request_questions();
  await f.core.wait_until_quiescent();
  const [request] = f.core.runtime_turn('core')!.pending_user_input_questions.keys();
  const scope = new UserInputAnswer({ question_id: 'scope', answers: ['Composer'] });
  const proof = new UserInputAnswer({ question_id: 'proof', answers: ['Browser test'] });
  expect(await f.core.answer_user_input('core', request, [scope, proof], 'op-1')).toBe('applied');
  expect(await f.core.answer_user_input('core', request, [proof, scope], 'op-1')).toBe('applied');
  expect(answer_rows()).toHaveLength(1);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

test('a repeat with a saved receipt gets its fate after the Ticket moved to a new conversation', async () => {
  const { f, raise } = await with_asks();
  await raise('first');
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  const record = { database: f.database, store: f.store } as unknown as ConversationViewRuntime;
  const app = await createApp(
    loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: f.database_path }),
    {
      database: f.database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: createConversationRoutes({
            core: f.core,
            record,
            writes: new ConversationHttpWriteScope(),
          }),
        },
      ],
    },
  );
  const answer = (operation_id: string, option_id = 'allow') =>
    app.inject({
      method: 'POST',
      url: '/api/conversation/conversations/core/permission-answers',
      payload: { ask_id: ask, option_id, operation_id },
    });
  try {
    expect((await answer('op-1')).json()).toEqual({ fate: 'applied' });
    const ticket = create(f.database);
    f.database.write((tx) => {
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
        VALUES('restarted','codex','model','/workspace','full',0)`,
      );
      tx.run("INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES('core',?)", [
        ticket.id,
      ]);
      tx.run("UPDATE tickets SET conversation_id='restarted' WHERE id=?", [ticket.id]);
    });
    const repeat = await answer('op-1');
    expect([repeat.statusCode, repeat.json()]).toEqual([200, { fate: 'applied' }]);
    expect((await answer('op-1', 'deny')).statusCode).toBe(422);
    expect((await answer('op-2')).statusCode).toBe(409);
  } finally {
    await app.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

test('answer uploads retain readable files and their identity across retries and stored replay', async () => {
  const { f, child, answer_rows } = await with_asks();
  await child.request_questions();
  await f.core.wait_until_quiescent();
  const [request_id] = f.core.runtime_turn('core')!.pending_user_input_questions.keys();
  const app = await createApp(
    loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: f.database_path }),
    {
      database: f.database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: createConversationRoutes({
            core: f.core,
            record: { database: f.database, store: f.store } as unknown as ConversationViewRuntime,
            writes: new ConversationHttpWriteScope(),
          }),
        },
      ],
    },
  );
  const uploads = new AttachmentUploadService(f.database, f.database_path);
  const proof_file = async (
    text: string,
    expected_conversation_id = 'core',
    filename = 'proof.txt',
  ) => {
    const bytes = Buffer.from(text);
    const { upload_id } = uploads.reserve(OWNER, {
      destination: { kind: 'conversation', id: 'core', expected_conversation_id },
      filename,
      byte_count: bytes.length,
    });
    await uploads.transfer(upload_id, Readable.from([bytes]));
    return { piece: 'attachment_upload', upload_id };
  };
  const original = await proof_file('attachment evidence');
  const send = (file = original, reverse = false) => {
    const proof = { answers: [], attachments: [file] };
    const scope = { answers: ['Composer'] };
    return app.inject({
      method: 'POST',
      url: '/api/conversation/conversations/core/user-input-answers',
      payload: {
        request_id,
        operation_id: 'upload-answer',
        answers: reverse ? { proof, scope } : { scope, proof },
      },
    });
  };
  // Review draws the waiting question from this read.
  const waiting = async () =>
    (await app.inject('/api/conversation/conversations/core')).json().pending_user_input;
  try {
    // An ordinary question carries neither mark of a form that takes only words and can be declined.
    const ordinary = await waiting();
    expect(ordinary).toMatchObject({ request_id, questions: [{}, {}] });
    expect(ordinary).not.toHaveProperty('can_decline');
    for (const question of ordinary.questions) expect(question).not.toHaveProperty('text_only');
    const old = await app.inject({
      method: 'POST',
      url: '/api/conversation/conversations/core/user-input-answers',
      payload: {
        request_id,
        operation_id: 'upload-answer',
        answers: {
          scope: { answers: ['Composer'] },
          proof: {
            answers: ['Proof'],
            attachments: [
              { piece: 'file', data: 'YQ==', file_name: 'proof.txt', media_type: 'text/plain' },
            ],
          },
        },
      },
    });
    expect(old.statusCode).toBe(422);
    expect(old.json()).toEqual({ detail: 'This file was sent in an old way. Attach it again.' });
    expect(answer_rows()).toHaveLength(0);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/conversation/conversations/core/user-input-answers',
      payload: {
        request_id,
        operation_id: 'missing-upload',
        answers: {
          scope: { answers: ['Composer'] },
          proof: {
            answers: [],
            attachments: [{ piece: 'attachment_upload', upload_id: 'missing' }],
          },
        },
      },
    });
    expect(missing.statusCode).toBe(404);
    const changed = await app.inject({
      method: 'POST',
      url: '/api/conversation/conversations/core/send',
      payload: {
        sender_message_id: 'stale-photo',
        sender_label: 'User',
        content: [await proof_file('fictional photo', 'old', 'lake.png')],
      },
    });
    expect(changed.statusCode).toBe(409);
    const message = 'The conversation changed. Remove and attach the file again.';
    expect(changed.json()).toMatchObject({ detail: message, error: { message } });
    expect((await send()).json()).toEqual({ fate: 'applied' });
    expect((await send(original, true)).json()).toEqual({ fate: 'applied' });
    const rows = answer_rows();
    expect(rows).toHaveLength(1);
    const payload = rows[0]
      .payload as import('../conversation/events.ts').UserInputAnsweredEventPayload;
    expect(payload.answered_by).toEqual({ kind: 'owner', id: 'owner' });
    const attachment = payload.answers.find((answer) => answer.question_id === 'proof')!
      .attachments![0];
    expect(
      Buffer.from(
        await new ConversationMessageFiles(f.database_path).read('core', attachment.stored_file_id),
      ).toString(),
    ).toBe('attachment evidence');
    const { row_body } = await import('../conversation/views/logic/bodies.ts');
    const source = f.store
      .read_events_after('core', 0)
      .find((row) => row.kind === 'user_input_requested')!.payload;
    const projected = row_body(source, {
      created_at: 100,
      settlement: payload,
    }) as import('../conversation/views/contracts.ts').UserInputRowBody;
    expect(
      projected.answers!.find((answer) => answer.question_id === 'proof')!.attachments,
    ).toEqual([
      {
        piece: 'file',
        stored_file_id: attachment.stored_file_id,
        media_type: 'text/plain',
        file_name: 'proof.txt',
        byte_count: 19,
      },
    ]);
    // Chat draws the question from this row. It carries the marks as the read above does.
    expect(projected).not.toHaveProperty('can_decline');
    for (const question of projected.questions) expect(question).not.toHaveProperty('text_only');
    const received = (await child.inspect()).answers['input-1'];
    expect(
      received.find((answer) => answer.question_id === 'proof')!.attachments![0].stored_file_id,
    ).toBe(attachment.stored_file_id);
    expect((await send(await proof_file('changed bytes'))).statusCode).toBe(422);
    expect(
      (await child.inspect()).calls.filter((call) => call.command === 'answer_user_input'),
    ).toHaveLength(1);
    await child.emit(
      new UserInputRequested({
        request: new BackendUserInputRequest({
          request_id: 'form-1',
          can_decline: true,
          questions: [
            new UserInputQuestion({
              question_id: 'place',
              header: 'Place',
              question: 'Where?',
              options: [],
              multi_select: false,
              allow_other: true,
              text_only: true,
            }),
          ],
        }),
      }),
    );
    await child.flush_events();
    await f.core.wait_until_quiescent();
    expect(await waiting()).toMatchObject({
      request_id: expect.stringContaining('form-1'),
      can_decline: true,
      questions: [{ question_id: 'place', text_only: true }],
    });
    const form = f.store
      .read_events_after('core', 0)
      .findLast((row) => row.kind === 'user_input_requested')!.payload;
    expect(row_body(form, { created_at: 100, settlement: null })).toMatchObject({
      can_decline: true,
      questions: [{ question_id: 'place', text_only: true }],
    });
  } finally {
    await app.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

test('an attachment-only free-text answer is valid, while a closed-choice answer cannot carry files', async () => {
  const { ordered_user_input_answers } = await import('../conversation/logic/user_input.ts');
  const { MessageFile } = await import('../conversation/message_content.ts');
  const question = new UserInputQuestion({
    question_id: 'proof',
    header: 'Proof',
    question: 'Which proof?',
    options: [new UserInputOption({ label: 'Browser', description: 'Browser proof' })],
    multi_select: false,
    allow_other: true,
  });
  const attachment = new MessageFile({
    stored_file_id: 'f_proof',
    file_name: 'proof.txt',
    media_type: 'text/plain',
    byte_count: 3,
  });
  const answer = new UserInputAnswer({
    question_id: 'proof',
    answers: [],
    attachments: [attachment],
  });
  expect(ordered_user_input_answers([question], [answer])).toEqual([answer]);
  const closed = new UserInputQuestion({ ...question, allow_other: false });
  expect(
    ordered_user_input_answers(
      [closed],
      [new UserInputAnswer({ ...answer, answers: ['Browser'] })],
    ),
  ).toBeNull();
  // A backend that carries words only: the core refuses what the driver could not send, before it
  // saves the answer, so a remote question never closes on a reply that the agent cannot get.
  const words = new UserInputQuestion({ ...question, multi_select: true, text_only: true });
  const given = (answers: string[], attachments = answer.attachments) =>
    ordered_user_input_answers(
      [words],
      [new UserInputAnswer({ question_id: 'proof', answers, attachments })],
    );
  expect(given(['Browser'])).toBeNull();
  expect(given(['Browser', 'one', 'two'], [])).toBeNull();
  expect(given(['  '], [])).toBeNull();
  expect(given(['Browser', 'one'], [])).not.toBeNull();
});

// Risk: an agent above the Ticket gives a yes that must come from the person.
test('only the User answers or declines a question that is for the User', async () => {
  const { f, child, answer_rows } = await with_asks();
  await child.emit(
    new UserInputRequested({
      request: new BackendUserInputRequest({
        request_id: 'yes-or-no',
        can_decline: true,
        questions: [
          new UserInputQuestion({
            question_id: ONLY_THE_USER_QUESTION,
            header: 'Start',
            question: 'May it start?',
            options: [new UserInputOption({ label: 'Yes', description: '' })],
            multi_select: false,
            allow_other: false,
          }),
        ],
      }),
    }),
  );
  await child.flush_events();
  await f.core.wait_until_quiescent();
  const [request] = f.core.runtime_turn('core')!.pending_user_input_questions.keys();
  const yes = [new UserInputAnswer({ question_id: ONLY_THE_USER_QUESTION, answers: ['Yes'] })];
  for (const agent of [
    { kind: 'manager', id: 'm_1' },
    { kind: 'chief', id: 'chief' },
    null,
  ] as const) {
    await expect(f.core.answer_user_input('core', request!, yes, 'op-1', agent)).rejects.toThrow(
      'Only the User can answer this question',
    );
    await expect(f.core.decline_user_input('core', request!, 'op-2', agent)).rejects.toThrow(
      'Only the User can answer this question',
    );
  }
  expect(answer_rows()).toHaveLength(0);
  expect(await f.core.answer_user_input('core', request!, yes, 'op-1', OWNER)).toBe('applied');
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});
