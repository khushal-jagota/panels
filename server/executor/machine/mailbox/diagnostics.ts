import { failure_detail } from '../failure_detail.ts';
export function mailbox_failure(error: unknown): string {
  return failure_detail(error);
}
