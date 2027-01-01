import { expect, test, vi } from 'vitest';
import { ContextCompacted, TurnEnded } from '../conversation/backends/contracts.ts';
import { PromptDeliveryInjected, PromptDeliveryStarted } from '../conversation/contracts.ts';
import { WORKER_STEP_SENDER_LABEL } from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { in_focus, row_body } from '../conversation/views/logic/bodies.ts';
import { OWNER } from '../core/contracts.ts';
import type { BroughtPages, Talk } from '../memory/contracts.ts';
import { setup } from './conversation_core_fixture.ts';

// Risk: the text of the memory looks like words of the User, a page comes twice, the guide of a step
// hides what it is about, or a memory that fails stops a message.
test('the memory goes beside a prompt and a steer, as a row from Regular Staff', async () => {
  const bring = vi.fn(async (_talk: Talk): Promise<BroughtPages | null> => ({
    pages: 2,
    text: 'PAGES ONE',
  }));
  const f = setup({
    core: {
      bring_memories: async (read_talk) => {
        const talk = read_talk();
        return talk && bring(talk);
      },
    },
  });
  await f.start();
  const send = (text: string, mode: 'queue' | 'steer', sender_label = 'owner') =>
    f.core.send('core', text_message_content(text), {
      sender_label,
      sender_message_id: `id ${text}`,
      ...(sender_label === 'owner' ? { sender: OWNER } : {}),
      mode,
    });
  const talk = () => bring.mock.lastCall![0];
  const received = async () => {
    const { calls } = await (await f.child).inspect();
    return JSON.stringify(calls.filter(({ command }) => /write_prompt|steer/.test(command)).at(-1));
  };
  const rows = () => f.store.read_events_after('core', 0).map((row) => row.payload);
  const end_turn = async () => {
    const child = await f.child;
    await child.emit(new TurnEnded({ ending: 'completed' }));
    await child.flush_events();
    await f.core.wait_until_quiescent();
  };

  const step =
    "Work ticket t_1 — Red buttons. It is at Stage 'x'; the Guide.\n\n[Ticket Brief]\nAsk before.\n[/Ticket Brief]\n\nMore Guide";
  expect(await send(step, 'queue', WORKER_STEP_SENDER_LABEL)).toBeInstanceOf(PromptDeliveryStarted);
  expect(talk()).toEqual({
    conversation_id: 'core',
    moment: 'start',
    user_message: false,
    turns: [{ by: 'user', text: 'Red buttons\nAsk before.' }],
    brought: [],
    brought_today: [],
    asks_first: true,
  });
  expect(await received()).toMatch(/More Guide.*Regular Staff:.*PAGES ONE/);
  const [, added] = rows();
  expect(added).toMatchObject({ sender: null, system_generated: true, memory_pages: 2 });
  expect(in_focus(added!)).toBe(false);
  expect(row_body(added!, { created_at: 1 })).toMatchObject({ memory_pages: 2 });

  bring.mockResolvedValueOnce({ pages: 1, text: 'PAGES TWO' });
  expect(await send('and this', 'steer')).toBeInstanceOf(PromptDeliveryInjected);
  expect(talk()).toMatchObject({ moment: 'message', user_message: true, brought: ['PAGES ONE'] });
  expect(talk().turns.map(({ text }) => text)).toEqual(['Red buttons\nAsk before.', 'and this']);
  expect(await received()).toMatch(/and this.*PAGES TWO/);
  expect(rows()).toHaveLength(4);

  bring.mockClear();
  expect(await send('/compact', 'steer')).toBeInstanceOf(PromptDeliveryInjected);
  expect(await send('A notice', 'steer', 'Regular Staff')).toBeInstanceOf(PromptDeliveryInjected);
  expect(bring).not.toHaveBeenCalled();

  await (await f.child).emit(new ContextCompacted());
  await end_turn();
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  bring.mockRejectedValueOnce(new Error('broken'));
  expect(await send('go on', 'queue')).toBeInstanceOf(PromptDeliveryStarted);
  expect(logged).toHaveBeenCalledOnce();
  expect(talk()).toMatchObject({ moment: 'after_compaction', brought: [] });
  expect(rows().at(-1)).toMatchObject({ content: text_message_content('go on') });
});
