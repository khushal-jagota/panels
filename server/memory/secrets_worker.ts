import { parentPort } from 'node:worker_threads';
import { clean_text } from './secrets.ts';

interface CleanWorkerRequest {
  readonly id: number;
  readonly op: 'clean' | 'is_clean';
  readonly text: string;
}

parentPort?.on('message', (req: CleanWorkerRequest) => {
  try {
    const cleaned = clean_text(req.text);
    if (req.op === 'is_clean') {
      const safe = cleaned === req.text && !/\[secret removed\]|<REDACTED:/i.test(cleaned);
      parentPort?.postMessage({ id: req.id, ok: true, safe });
    } else {
      parentPort?.postMessage({ id: req.id, ok: true, text: cleaned });
    }
  } catch (error) {
    parentPort?.postMessage({
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
