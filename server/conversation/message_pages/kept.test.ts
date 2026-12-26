/** Risk: the page that the User saw and answered is replaced by a later copy of its file. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { CHIEF_AGENT_KEY } from '../../managers/supervisors.ts';
import { setup } from '../../tests/conversation_core_fixture.ts';
import { fixture_path } from '../../tests/ticket_fixture.ts';
import { AgentMessageEventPayload } from '../events.ts';
import { text_message_content } from '../message_content.ts';
import { ConversationMessageFiles } from '../record/message_files.ts';
import { KeptMessagePages } from './kept.ts';

test('a page of another machine stays as it was first shown, and gets its missing files', async () => {
  const f = setup();
  await f.start();
  f.database.write((tx) => {
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [CHIEF_AGENT_KEY, 'core']);
    tx.run('UPDATE conversations SET machine_id=?', [ORIGINAL_MAC_MACHINE_ID]);
  });
  const [message] = f.store.append_events('core', [
    new AgentMessageEventPayload({
      content: text_message_content(
        '![Shown](/files/chief/shown.html)\n\n![Unseen](/files/chief/unseen.html)',
      ),
    }),
  ]);
  const path = fixture_path(f.database);
  const files = new ConversationMessageFiles(path);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const pages = new KeptMessagePages(f.database, path, files);
  onTestFinished(async () => {
    await pages.close();
    vi.useRealTimers();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  });
  const folder = join(dirname(path), 'files', 'chief');
  await mkdir(folder, { recursive: true });
  const write = (name: string, text: string) => writeFile(join(folder, name), text);
  const copy = (place: number) =>
    readFile(files.path_of('core', `page_${message!.sequence}_${place}`), 'utf8');
  const image = (text: string) => `<img src="data:image/png;base64,${btoa(text)}">`;
  const pictures = '<img src="here.png"><img src="late.png">';
  for (const name of ['shown.html', 'unseen.html']) await write(name, `First${pictures}`);
  await write('here.png', 'first');

  pages.keep_new(message!);
  await vi.advanceTimersByTimeAsync(4_000);
  await vi.waitFor(async () => {
    for (const place of [0, 1])
      expect(await copy(place)).toBe(`First${image('first')}<img src="late.png">`);
  });
  await pages.keep_if_missing('core', { sequence: message!.sequence, place: 0 });

  for (const name of ['shown.html', 'unseen.html']) await write(name, `Second${pictures}`);
  await write('here.png', 'second');
  await write('late.png', 'late');
  await vi.advanceTimersByTimeAsync(26_000);
  await vi.waitFor(async () =>
    expect(await copy(1)).toBe(`Second${image('second')}${image('late')}`),
  );
  await vi.waitFor(async () =>
    expect(await copy(0)).toBe(`First${image('first')}${image('late')}`),
  );
});
