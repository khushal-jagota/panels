import { answer_requests } from '../core/request_worker.ts';
import { clean_text } from './secrets.ts';

export interface CleanWorkerRequest {
  readonly op: 'clean' | 'is_clean';
  readonly text: string;
}

answer_requests((req: CleanWorkerRequest): string | boolean => {
  const cleaned = clean_text(req.text);
  if (req.op === 'is_clean') {
    return cleaned === req.text && !/\[secret removed\]|<REDACTED:/i.test(cleaned);
  }
  return cleaned;
});
