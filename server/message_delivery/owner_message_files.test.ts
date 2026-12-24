/** Risk: A file lands in the wrong place, twice or nowhere, or the words around it change. */
import { expect, test } from 'vitest';
import { owner_message_pieces } from './owner_message_files.ts';

const file = (filename: string) => ({ upload_id: `upload of ${filename}`, filename });
const drawn = (message: string, ...names: string[]) =>
  owner_message_pieces(message, names.map(file)).map((piece) =>
    piece.piece === 'text' ? piece.text : piece,
  );
const upload = (filename: string) => ({
  piece: 'attachment_upload',
  upload_id: `upload of ${filename}`,
});

test('a file goes on the line that holds only its name, and the others follow the words', () => {
  expect(
    drawn(
      'Before\n![](one two.png)\nBetween\n[the data](a%20b.csv)\nAfter',
      'last.pdf',
      'a b.csv',
      'one two.png',
    ),
  ).toEqual([
    'Before',
    upload('one two.png'),
    'Between',
    upload('a b.csv'),
    'After',
    upload('last.pdf'),
  ]);
});

test('a line that does not place an attached file stays as written', () => {
  const words = [
    '![](other.png)',
    'See ![](one.png) here',
    '- ![](one.png)',
    '```',
    '![](one.png)',
    '```',
  ].join('\n');
  expect(drawn(words, 'one.png')).toEqual([words, upload('one.png')]);
  expect(drawn('![](one.png)\n![](one.png)', 'one.png')).toEqual([
    upload('one.png'),
    '![](one.png)',
  ]);
});
