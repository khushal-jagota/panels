import { readFile } from 'node:fs/promises';
import WordExtractor from 'word-extractor';

// The path reader can stall on a compressed DOCX when its XML spans many chunks.
const word = await new WordExtractor().extract(await readFile(process.argv[2]!));
process.stdout.write(
  [
    word.getHeaders(),
    word.getBody(),
    word.getTextboxes(),
    word.getFootnotes(),
    word.getEndnotes(),
    word.getAnnotations(),
  ].join('\n'),
);
