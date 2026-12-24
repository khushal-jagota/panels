// @vitest-environment happy-dom
import { mount, unmount } from 'svelte';
import { expect, it, vi } from 'vitest';
import MarkdownBlock from '../src/components/MarkdownBlock.svelte';
import ProposalCard from '../src/components/proposalCard/ProposalCard.svelte';
import { conversationFileTarget, resolvePreview } from '../src/lib/filePreview';
import { friendlyFileType } from '../../server/shared/fileTypes.ts';
import { card_of_text } from '../../server/tickets/logic/proposal_parts/contracts.ts';

const inChat = (fileName: string) => resolvePreview(conversationFileTarget('/api/conversation/conversations/c-1/files/f_1', fileName)!).kind;
const onTicket = (path: string) => resolvePreview({ kind: 'ticket-file', ticketId: 't_abc12345', path }).kind;

it('names each file type, opens it the same way in chat and on a Ticket, and shows a page live only in a proposal', async () => {
  expect(friendlyFileType('export-2026-v1.csv', 'text/csv')).toBe('CSV');
  expect(friendlyFileType('shot.PNG', 'image/png')).toBe('PNG');
  expect(friendlyFileType('notes', 'text/plain; charset=utf-8')).toBe('Text');
  expect(friendlyFileType('blob', 'application/octet-stream')).toBe('File');
  expect(friendlyFileType('.env')).toBe('File');
  for (const [name, kind] of [
    ['a.txt', 'text'], ['a.LOG', 'text'], ['a.json', 'text'], ['a.yaml', 'text'], ['a.toml', 'text'], ['a.xml', 'text'],
    ['a.diff', 'text'], ['a.py', 'text'], ['a.csv', 'table'], ['a.md', 'markdown'], ['a.pdf', 'pdf'], ['a.png', 'image'],
    ['a.zip', 'download'], ['a.weird', 'download'], ['constructor', 'download'],
  ]) expect([name, inChat(name!), onTicket(name!)]).toEqual([name, kind, kind]);
  // Only a page that a Ticket holds runs. A page from chat shows its source.
  expect([inChat('page.html'), onTicket('page.html')]).toEqual(['text', 'html']);

  // The image line of a page opens the page from a message. In a proposal it is live, also in a sentence and a list.
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const page = '/files/tickets/t_abc12345/artifacts/page.html';
  const kept = '/files/tickets/t_abc12345/filed/f_1/page.html';
  const chat = document.createElement('div');
  chat.className = 'chat-thread';
  document.body.append(chat);
  const shown = [
    mount(MarkdownBlock, { target: chat, props: { text: `See ![The page](${page}).\n\n- ![](${page})\n\n![Old](artifacts/old.png)` } }),
    mount(ProposalCard, { target: document.body, props: { card: card_of_text(`See ![One](${kept}).\n\n- ![Two](${kept})`) } })
  ];
  try {
    await vi.waitFor(() => expect(document.querySelectorAll('[data-live-page]')).toHaveLength(2));
    const links = [...chat.querySelectorAll<HTMLAnchorElement>('a')];
    expect(links.map((link) => link.textContent)).toEqual(['The page', 'page.html']);
    expect(links[0]!.getAttribute('href')).toContain('page.html');
    // Older proposals name a picture without its full address.
    expect(chat.querySelectorAll('[data-file-preview-kind="image"]')).toHaveLength(1);
    expect(document.querySelector('img')).toBeNull();
    expect(chat.querySelector('[data-live-page]')).toBeNull();
  } finally {
    await Promise.all(shown.map((one) => unmount(one)));
    vi.unstubAllGlobals();
  }
});
