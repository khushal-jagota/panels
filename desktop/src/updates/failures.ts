import type { Cause, Report } from '../failures/contracts';

// Only proven local failures and complete replies can supply a diagnostic, because unknown
// transport errors include ordinary loss of contact.
export class UpdateFault extends Error {
  constructor(readonly failure: Cause, message: string, cause?: unknown) {
    super(message, { cause });
  }
}

export function reportCheck(error: unknown, report: Report): void {
  if (error instanceof UpdateFault) return report(error.failure);
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND':
    case 'ERR_UPDATER_NO_FILES_PROVIDED':
    case 'ERR_UPDATER_INVALID_UPDATE_INFO':
    case 'ERR_UPDATER_INVALID_VERSION':
    case 'ERR_UPDATER_NO_CHECKSUM':
      report('metadata');
      break;
    case 'ENOSPC':
    case 'EROFS':
      report('save');
      break;
  }
}

// Do not wait on the error body, or count a response cut off after the headers.
export function refused(response: Response, cause: 'check' | 'download', report: Report): void {
  if ([408, 502, 503, 504].includes(response.status)) return;
  if (!response.body) return report(cause);
  void response.body.pipeTo(new WritableStream()).then(() => report(cause), () => {});
}

// A confirmed update can be cut off while the workspace saves its edits, and native staging
// intercepts Quit.
export class ConfirmedSave {
  private pending?: { report: Report; mac: boolean };

  async protect(save: () => Promise<unknown>, report: Report, mac: boolean, pagePresent: () => boolean): Promise<boolean> {
    this.pending = { report, mac };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 10_000); });
      const saved = await Promise.race([save(), limit]);
      // Only the original page can confirm that its edits failed to save.
      if (saved === false && this.pending && pagePresent()) report('edits');
      return saved === true;
    } finally { clearTimeout(timer); this.pending = undefined; }
  }

  quit(): void {
    if (this.pending?.mac) this.pending.report('interrupted');
    this.pending = undefined;
  }
}
