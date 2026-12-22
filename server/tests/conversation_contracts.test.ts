import { describe, expect, it } from 'vitest';
import {
  MessageText,
  MessageImage,
  MessageContentEmpty,
  MessageContentNotPieces,
  ComposedMessageDoesNotContainSenderContent,
  require_message_content,
  message_content_from_stored,
  message_content_json_entries,
  sender_labeled_composed_message_content,
} from '../conversation/message_content.ts';

describe('conversation contract boundaries outside the comparison host', () => {
  it('refuses runtime values that are not message pieces', () => {
    // HTTP JSON decoding creates pieces first, so it cannot exercise this in-process door.
    expect(() => require_message_content('words')).toThrow(MessageContentNotPieces);
    expect(() => require_message_content([{ text: 'untyped' }])).toThrow(MessageContentNotPieces);
    expect(() => require_message_content([])).toThrow(MessageContentEmpty);
  });
  it('preserves sender content through composition and stored message conversion', () => {
    // The fake composes its own correct role prefix. It cannot produce a broken suffix.
    const image = new MessageImage({ stored_file_id: 'picture', media_type: 'image/png' });
    const sender = [new MessageText({ text: 'exact words' }), image];
    const composed = [new MessageText({ text: 'role\n\nexact words' }), image];
    const labeled = sender_labeled_composed_message_content(composed, sender, 'Owner');
    expect(labeled).toEqual([new MessageText({ text: 'role\n\nOwner:\nexact words' }), image]);
    expect(message_content_from_stored(message_content_json_entries(labeled))).toEqual(labeled);
    expect(() => sender_labeled_composed_message_content([image], sender, 'Owner')).toThrow(
      ComposedMessageDoesNotContainSenderContent,
    );
  });
});
