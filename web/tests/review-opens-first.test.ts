// @vitest-environment happy-dom
import { tabStorage } from "./support/tabStorage";
import { expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

const posted = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async (_path: string, body: { sender_message_id?: string }) => {
    posted.push(body.sender_message_id);
    return { fate: 'accepted', conversation_id: 'c' };
  })
}));

import { cachedImport, importSettled } from '../src/lib/lazyViews';
import { recallSentMessages, saveSentMessages } from './support/outbox';

// Risk: a message waits, the page reloads, and Review is the first screen to open the list of
// sent messages. Its reply box saved the list before the list had read its saved copy, so the
// message was gone from the tab and never sent. This module has not opened the list yet, as
// after a reload.
it('keeps and sends a waiting message when Review opens first after a reload', async () => {
  tabStorage(true);
  vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
  await saveSentMessages('owner:chief', [{
    messageId: 'waiting', restored: false, conversationId: 'c', content: [{ piece: 'text', text: 'Waiting words' }],
    senderLabel: 'owner', mode: 'queue', sentAtUnixMilliseconds: 1, fate: { kind: 'waiting' },
    request: { conversation_id: 'c', sender_label: 'owner', mode: 'queue', sender_message_id: 'waiting', sent_at_unix_milliseconds: 1 }
  }]);
  const key = './ReviewStaffMessage.svelte';
  const load = () => import('../src/components/ReviewStaffMessage.svelte');
  await expect(cachedImport(key, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  expect(importSettled(key)).toBe(false);
  const retry = cachedImport(key, load);
  expect(cachedImport(key, load)).toBe(retry);
  const { default: ReviewStaffMessage } = await retry;
  expect(importSettled(key)).toBe(true);
  expect(cachedImport(key, load)).toBe(retry);
  const review = mount(ReviewStaffMessage, { target: document.body });
  try {
    await vi.waitFor(() => expect(posted).toEqual(['waiting']));
    expect((await recallSentMessages('owner:chief')).map(message => message.messageId)).toEqual(['waiting']);
  } finally {
    await unmount(review);
  }
});
