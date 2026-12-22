import { describe, expect, it } from 'vitest';
import {
  boundedTextPreview, conversationFileTarget, MAX_TEXT_PREVIEW_BYTES, previewHashHref, resolvePreview, targetFromPreviewHref,
} from '../src/lib/filePreview';
import { friendlyFileType } from '../src/lib/fileTypes';

const href = '/api/conversation/conversations/c-1/files/f_1';
const inChat = (fileName: string) => resolvePreview(conversationFileTarget(href, fileName)!).kind;
const onTicket = (path: string) => resolvePreview({ kind: 'ticket-file', ticketId: 't_abc12345', path }).kind;

describe('file types', () => {
  it('calls a file by its friendly name, never its media type', () => {
    expect(friendlyFileType('export-2026-v1.csv', 'text/csv')).toBe('CSV');
    expect(friendlyFileType('shot.PNG', 'image/png')).toBe('PNG');
    expect(friendlyFileType('notes', 'text/plain; charset=utf-8')).toBe('Text');
    expect(friendlyFileType('blob', 'application/octet-stream')).toBe('File');
    expect(friendlyFileType('.env')).toBe('File');
  });

  it('opens a file the same way in chat and on a Ticket', () => {
    for (const [name, kind] of [
      ['a.txt', 'text'], ['a.LOG', 'text'], ['a.json', 'text'], ['a.yaml', 'text'], ['a.toml', 'text'], ['a.xml', 'text'],
      ['a.diff', 'text'], ['a.py', 'text'], ['a.csv', 'table'], ['a.md', 'markdown'], ['a.pdf', 'pdf'], ['a.png', 'image'],
      ['a.zip', 'download'], ['a.weird', 'download'], ['constructor', 'download'],
    ]) expect([name, inChat(name!), onTicket(name!)]).toEqual([name, kind, kind]);
  });

  it('shows a page from chat as its source, and runs only a page that a Ticket holds', () => {
    expect(inChat('page.html')).toBe('text');
    expect(onTicket('page.html')).toBe('html');
  });

  it('stops a text preview at 256 KB, between two characters', () => {
    expect(MAX_TEXT_PREVIEW_BYTES).toBe(262_144);
    const whole = 'a'.repeat(262_144);
    expect(boundedTextPreview(whole)).toEqual({ text: whole, cut: false });
    expect(boundedTextPreview('a'.repeat(262_143) + 'é')).toEqual({ text: 'a'.repeat(262_143), cut: true });
  });

  it('keeps a file from chat in the address of the viewer, and refuses any other address', () => {
    const file = { kind: 'conversation-file', href, fileName: 'site plan.yaml' } as const;
    expect(targetFromPreviewHref(previewHashHref(file))).toEqual(file);
    for (const other of ['https://example.test/a.yaml', '/api/tickets', 'data:text/plain;base64,aGk='])
      expect(targetFromPreviewHref(`#/preview?source=conversation&name=a.txt&href=${encodeURIComponent(other)}`)).toBeNull();
  });
});
