import type { PageDocument } from '../shared/page_blocks/index.ts';
import type { PageSave, StepsToSend } from '../shared/page_steps/index.ts';
import type { By } from '../things/index.ts';

/** The text of a page, and the place where it stands. */
export interface PageText {
  readonly place: string;
  readonly document: PageDocument;
}

/** A save, and who made it. */
export interface PageSaveBy extends PageSave {
  readonly by: By;
}

/** Each change of a page is one of these. `saw` is always a `PagePlace`. */
export type PageWordsData = PagePlace | PageSteps | PageMarkdown | PagePiece;
/** Also what stands in `before` and `after` of a line of the record. */
export interface PagePlace {
  readonly place: string;
}
/** What a person wrote in a window. */
export interface PageSteps {
  readonly sent: StepsToSend;
}
/** The whole new text, such as from an agent. Only the lines that differ from `saw` change. */
export interface PageMarkdown {
  readonly markdown: string;
}
/** Words of the page, as its Markdown has them, and what comes in their place. */
export interface PagePiece {
  readonly replace: string;
  readonly with: string;
}

/** What the live subscription `page_words` sends, by the name of the frame. */
export interface PageWordsFrames {
  /**
   * First, as it stands now or as it stood at `from`. It comes again if the home does not know the
   * place of the window.
   */
  page: PageText;
  /** All saves after the last frame, also those of this window. */
  saves: readonly PageSaveBy[];
}
