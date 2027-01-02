import { submittedFields } from "./htmlAnswers";
import { SvelteMap } from "svelte/reactivity";
import { answersIn, answersSent, linkedAnswers, pageAnswers } from "./htmlAnswersKept.svelte";
import type { ComposerSendContext } from "./conversation/attachmentUploads/contracts";

type Source = {
  conversationId: string;
  scope: string;
  page: string;
  sequence: number;
  place: number;
  closed?: boolean;
  dismiss?: () => void;
};

/** The HTML in messages that stands on the screen now. */
const sources = new SvelteMap<string, Source>();
export function offerAnswers(source: Source): () => void {
  const key = JSON.stringify([source.scope, source.page]);
  sources.set(key, source);
  return () => {
    if (sources.get(key) === source) sources.delete(key);
  };
}

export function replyAnswers(conversationId: string | null, only?: readonly number[]) {
  const files: (Omit<Source, "sequence" | "place"> & Partial<Source>)[] = conversationId === null ? []
    : linkedAnswers(conversationId).map((link) => ({ ...link, conversationId }));
  const tiles = [...files, ...sources.values()].flatMap((source) => {
    // A Review reply sees only the messages of its own box.
    if (source.conversationId !== conversationId || (only !== undefined && (source.sequence === undefined || !only.includes(source.sequence)))) return [];
    const { scope, page } = source;
    const answers = answersIn(scope, page);
    const kept = pageAnswers(scope, page);
    if (!kept || !answers.text || answers.sent === answers.text) return [];
    return [{ ...source, ...answers, fields: submittedFields(kept) }];
  });
  const pages = tiles.flatMap(({ sequence, place, fields }) =>
    sequence === undefined || place === undefined ? [] : [{ sequence, place, fields }],
  );
  const finished = [...new Set(tiles.flatMap((tile) => tile.sequence ?? []))];
  const request: ComposerSendContext["answers"] = tiles.length
    ? {
        owner_read_through_sequence: 0,
        ...(finished.length && { owner_finished_sequences: finished }),
        ...(pages.length === 1 ? { answers_page: pages[0] } : pages.length ? { answers_pages: pages } : {}),
      }
    : {};
  return {
    tiles,
    request,
    text: tiles.map((tile) => tile.text).join("\n\n"),
    waits: tiles.some((tile) => tile.waits),
    sent() {
      for (const tile of tiles) if (tile.place === undefined) answersSent(tile.scope, tile.page, tile.text);
    },
  };
}
export type ReplyAnswers = ReturnType<typeof replyAnswers>;
export const shownAnswers = Symbol("Answers on the send button");
