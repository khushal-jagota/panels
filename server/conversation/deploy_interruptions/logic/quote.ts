import { MessageText, type MessageContent, type MessagePiece } from '../../message_content.ts';

/** The machine refuses a prompt above 1 MB, and one character can take 6 bytes of it. */
const MAX_QUOTED_MESSAGE_CHARACTERS = 20_000;
const MAX_QUOTE_CHARACTERS = 60_000;

const before_a_cut = (count: number) => ({
  before:
    (count === 1
      ? '1 message came just before the cut. You can have read it already.'
      : `${count} messages came just before the cut. You can have read them already.`) +
    ' Act only on what you did not read.',
  after: 'End of the messages from before the cut.',
});
export function quote_messages(
  messages: readonly { sender_label: string; sent_at_ms: number; content: MessageContent }[],
  words: { readonly before: string; readonly after: string } = before_a_cut(messages.length),
): MessagePiece[] {
  if (messages.length === 0) return [];
  let quote_characters_left = MAX_QUOTE_CHARACTERS;
  const quoted = messages.flatMap(({ sender_label, sent_at_ms, content }) => {
    let characters_left = Math.min(MAX_QUOTED_MESSAGE_CHARACTERS, quote_characters_left);
    let characters_cut = 0;
    const pieces = content.map((piece) => {
      if (!(piece instanceof MessageText)) return piece;
      // A cut through a surrogate pair leaves half a character.
      const text = piece.text.slice(0, characters_left).replace(/[\uD800-\uDBFF]$/, '');
      characters_left -= text.length;
      quote_characters_left -= text.length;
      characters_cut += piece.text.length - text.length;
      return new MessageText({ text });
    });
    return [
      new MessageText({
        text: `\n\nFrom ${sender_label}, at ${new Date(sent_at_ms).toISOString().slice(0, 16).replace('T', ' ')} UTC:\n`,
      }),
      ...pieces,
      ...(characters_cut
        ? [
            new MessageText({
              text: `\n[This message is too long. Its last ${characters_cut} characters are not here.]`,
            }),
          ]
        : []),
    ];
  });
  return [
    new MessageText({ text: `\n\n${words.before}` }),
    ...quoted,
    new MessageText({ text: `\n\n${words.after}` }),
  ];
}
