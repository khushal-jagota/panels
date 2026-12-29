import { randomUUID } from 'node:crypto';
import { PlannerError } from '../core/contracts.ts';

type SortRequest = { id: string; state: 'running' | 'done' | 'failed'; started: number };

// One Review per home. A lost agent response must not block the button indefinitely.
export class ReviewSort {
  private latest: SortRequest | null = null;

  status() {
    const job = this.latest;
    if (job?.state === 'running' && Date.now() - job.started >= 5 * 60_000) job.state = 'failed';
    return job;
  }

  async start(send: (id: string, prompt: string) => Promise<boolean>) {
    const active = this.status();
    if (active?.state === 'running') return active;
    const id = randomUUID();
    const job: SortRequest = { id, state: 'running', started: Date.now() };
    this.latest = job;
    try {
      const accepted = await send(
        id,
        [
          'The User pressed Reorganize queue in Review. Sort the whole queue now, including skipped cards.',
          'Read panels review --json. Use panels move-review-cards as needed before setting the order.',
          'Finish with panels order-review-cards --request ' +
            id +
            ' followed by the IDs in order, or --oldest-first.',
          'If you cannot finish, run panels order-review-cards --request ' + id + ' --failed.',
          'Do not send the User a message about this request, even on failure. Review shows the result.',
        ].join('\n'),
      );
      if (!accepted && job.state === 'running') job.state = 'failed';
    } catch (error) {
      if (job.state === 'running') job.state = 'failed';
      throw error;
    }
    return job;
  }

  pending(id: unknown) {
    const job = this.status();
    if (!job || job.id !== id || job.state !== 'running')
      throw new PlannerError('validation', 'This Review request is no longer active.');
    return job;
  }
}
