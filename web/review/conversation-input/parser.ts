// The opaque-origin review artifact cannot start a module worker, so this parser runs without
// one.
import { parseMarkdown } from '../../src/lib/markdownPipeline';
import type { ParsedMarkdown } from '../../src/lib/markdown/contracts';
import type { ViewRowBody } from '../../src/lib/conversation/view/contracts';

export async function parseMarkdownInWorker(source: string, signal: AbortSignal): Promise<ParsedMarkdown> {
  signal.throwIfAborted();
  return parseMarkdown(source);
}
export async function parseDeferredViewBody(source: string, signal: AbortSignal): Promise<ViewRowBody> {
  signal.throwIfAborted();
  return JSON.parse(source) as ViewRowBody;
}
