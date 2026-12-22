import type { Report } from './contracts';

// Work that outlives a server change must not report to the next home.
let current: Report = () => {};
export function setReporter(report: Report): void { current = report; }
export function reporter(): Report {
  const selected = current;
  return cause => { if (selected === current) selected(cause); };
}

/** A native load and its watchdog can fail together. Only the first signal counts. */
export class WorkspaceAttempt {
  private answered = false;
  private lost = false;
  private ended = false;
  private readonly report = reporter();
  private readonly requests = new Set<number>();

  request(id: number): void {
    if (!this.ended) this.requests.add(id);
  }

  complete(id: number, ok: boolean): void {
    if (!this.requests.delete(id)) return;
    if (ok) this.answered = true;
    else this.lost = true;
  }

  suspend(): void { this.lost = true; }

  fail(event: 'timeout' | 'did-fail-load' | 'render-process-gone', reason?: string): void {
    if (this.ended) return;
    this.ended = true;
    if (event === 'render-process-gone') {
      if (reason === 'crashed') this.report('crash');
      if (reason === 'oom') this.report('memory');
      if (reason === 'launch-failed') this.report('launch');
    } else if (event === 'did-fail-load') {
      // The observer admits only local file errors.
      this.report('load');
    } else if (!this.lost && (this.answered || this.requests.size === 0)) {
      // Before the first API request, readiness depends entirely on local files.
      this.report('timeout');
    }
  }
}

// The desktop has one main workspace. A late response belongs to its original navigation.
export let workspace: WorkspaceAttempt | undefined;
export function startWorkspace(active: boolean): void {
  workspace = active ? new WorkspaceAttempt() : undefined;
}
