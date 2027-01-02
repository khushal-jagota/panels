import type { MarkdownParseReply, MarkdownParseRequest, ParsedMarkdown } from './contracts';
import type { ViewRowBody } from '../conversation/view/contracts';

export type MarkdownWorkerOptions = { agentText?: boolean; streaming?: boolean };
type WorkerParseRequest = MarkdownParseRequest & MarkdownWorkerOptions;
type Result = ParsedMarkdown | ViewRowBody;
type Job = { id: number; source: string; kind: MarkdownParseRequest['kind']; options?: MarkdownWorkerOptions;
  resolve: (document: Result) => void; reject: (error: Error) => void; cleanup: () => void };
const WORKER_IDLE_MS = 30_000;
let sequence = 0;
let active: Job | null = null;
let worker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const waiting: Job[] = [];

function clearIdleTimer(): void {
  if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
}
function scheduleIdleRelease(): void {
  clearIdleTimer();
  if (!worker) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!active && waiting.length === 0) releaseWorker();
  }, WORKER_IDLE_MS);
  (idleTimer as { unref?: () => void } | null)?.unref?.();
}

function finish(error?: Error, document?: Result): void {
  const job = active;
  active = null;
  if (job) {
    job.cleanup(); job.source = '';
    if (error) job.reject(error);
    else job.resolve(document!);
  }
  startNext();
}
function releaseWorker(): void { clearIdleTimer(); worker?.terminate(); worker = null; }
function startNext(): void {
  if (active) return;
  const job = waiting.shift();
  if (!job) { scheduleIdleRelease(); return; }
  clearIdleTimer();
  active = job;
  try {
    worker ??= new Worker(new URL('./parser.worker.ts', import.meta.url), { type: 'module' });
    const owner = worker;
    owner.onmessage = (event: MessageEvent<MarkdownParseReply>) => {
      if (owner !== worker || event.data.id !== active?.id) return;
      if ('error' in event.data) finish(new Error(event.data.error));
      else if (job.kind === 'markdown' && 'document' in event.data) finish(undefined, event.data.document);
      else if (job.kind === 'view-body' && 'body' in event.data) finish(undefined, event.data.body);
      else finish(new Error('Unexpected text parser response.'));
    };
    owner.onerror = () => {
      if (owner !== worker) return;
      releaseWorker(); finish(new Error('Text preview could not load.'));
    };
    const request: WorkerParseRequest = job.options
      ? { id: job.id, source: job.source, kind: job.kind, ...job.options }
      : { id: job.id, source: job.source, kind: job.kind };
    owner.postMessage(request);
    job.source = '';
  } catch (error) {
    releaseWorker(); finish(error instanceof Error ? error : new Error(String(error)));
  }
}

function parse(source: string, signal: AbortSignal, kind: MarkdownParseRequest['kind'], options?: MarkdownWorkerOptions): Promise<Result> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const abort = () => {
      if (active === job) {
        releaseWorker(); finish(new DOMException('Aborted', 'AbortError'));
      } else {
        const index = waiting.indexOf(job);
        if (index >= 0) waiting.splice(index, 1);
        job.cleanup(); job.source = ''; reject(new DOMException('Aborted', 'AbortError'));
      }
    };
    const job: Job = { id: ++sequence, source, kind, options, resolve, reject,
      cleanup: () => signal.removeEventListener('abort', abort) };
    signal.addEventListener('abort', abort, { once: true });
    waiting.push(job); startNext();
  });
}
export function parseMarkdownInWorker(source: string, signal: AbortSignal, options?: MarkdownWorkerOptions): Promise<ParsedMarkdown> {
  return parse(source, signal, 'markdown', options) as Promise<ParsedMarkdown>;
}
export function parseDeferredViewBody(source: string, signal: AbortSignal): Promise<ViewRowBody> {
  return parse(source, signal, 'view-body') as Promise<ViewRowBody>;
}
