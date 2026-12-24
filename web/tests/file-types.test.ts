import { expect, it } from 'vitest';
import { conversationFileTarget, resolvePreview } from '../src/lib/filePreview';
import { friendlyFileType } from '../../server/shared/fileTypes.ts';

const inChat = (fileName: string) => resolvePreview(conversationFileTarget('/api/conversation/conversations/c-1/files/f_1', fileName)!).kind;
const onTicket = (path: string) => resolvePreview({ kind: 'ticket-file', ticketId: 't_abc12345', path }).kind;

it('names each file type, and opens it the same way in chat and on a Ticket', () => {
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
});
