import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import WordExtractor from 'word-extractor';
import { file_type } from '../files/mime.ts';

async function pdf_words(path: string) {
  const library = await PDFiumLibrary.init();
  try {
    const pdf = await library.loadDocument(await readFile(path));
    try {
      const pages = [];
      for (const page of pdf.pages()) {
        pages.push(page.getText());
        page.close();
      }
      return pages.join('\n');
    } finally {
      pdf.destroy();
    }
  } finally {
    library.destroy();
  }
}

export async function file_words(path: string, name: string, media_type: string) {
  if (media_type === 'application/pdf') return pdf_words(path);
  if (['.doc', '.docx', '.docm'].includes(extname(name).toLowerCase())) {
    const word = await new WordExtractor().extract(path);
    return [
      word.getHeaders(),
      word.getBody(),
      word.getTextboxes(),
      word.getFootnotes(),
      word.getEndnotes(),
      word.getAnnotations(),
    ].join('\n');
  }
  if (
    media_type.startsWith('text/') ||
    file_type(name).mime.startsWith('text/') ||
    ['application/json', 'application/x-ndjson'].includes(media_type)
  )
    return readFile(path, 'utf8');
  return '';
}
