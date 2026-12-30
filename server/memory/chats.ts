import type { CHAT_EXPORTS } from '../drivers/built_in.ts';
import { createHash } from 'node:crypto';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { clean_record } from './secrets.ts';
import { with_media_file } from './brain/media.ts';
import type { GBrain } from './brain/gbrain.ts';

export type ChatFormat = (typeof CHAT_EXPORTS)[keyof typeof CHAT_EXPORTS]['format'];
export interface ChatSelection {
  format: ChatFormat;
  chats: Record<string, unknown>[];
  confirmation?: string;
}

interface Receipt {
  source_id: string;
  files: {
    path: string;
    error?: string;
    sessions: {
      baseSlug: string;
      statuses: string[];
      error?: string;
      skipped?: string;
      pending?: string[];
    }[];
  }[];
  pages: { imported: number; skipped: number; planned: number; pending: number; errored: number };
  slugsTouched: string[];
  redactions: number;
}

export async function ingest_chats(
  brain: Pick<GBrain, 'run'>,
  temporary: string,
  format: ChatFormat,
  chats: unknown[],
  preview: boolean,
) {
  return with_media_file(
    temporary,
    'conversations.json',
    Buffer.from(JSON.stringify(chats)),
    async (path) => {
      const { code, out } = await brain.run([
        'transcripts',
        'ingest',
        path,
        '--format',
        format,
        '--source-id',
        'default',
        '--json',
        ...(preview ? ['--dry-run'] : []),
      ]);
      const failed = () =>
        new PlannerError(
          'validation',
          'GBrain could not read this selection. Check the export and try again.',
        );
      let receipt: Receipt;
      try {
        receipt = JSON.parse(out);
      } catch {
        throw failed();
      }
      const file = receipt.files?.[0];
      if (
        receipt.source_id !== 'default' ||
        receipt.files?.length !== 1 ||
        file?.path !== path ||
        file.error ||
        !receipt.pages
      )
        throw failed();
      if (code !== 0 && !receipt.pages.pending && !receipt.pages.errored) throw failed();
      return receipt;
    },
  );
}

export async function selected_chats(
  input: ChatSelection,
  ingest: (chats: unknown[], preview: boolean) => Promise<Receipt>,
  read: (slug: string) => Promise<boolean>,
) {
  const { format, chats, confirmation } = input;
  if (
    !chats.length ||
    !chats.every(
      (chat) =>
        is_record(chat) &&
        (format === 'chatgpt' ? is_record(chat.mapping) : Array.isArray(chat.chat_messages)),
    )
  )
    throw new PlannerError('validation', 'Choose conversations from one supported export.');
  const cleaned = clean_record(chats);
  const digest = createHash('sha256')
    .update(JSON.stringify([format, cleaned]))
    .digest('hex');
  if (!confirmation) {
    const receipt = await ingest(cleaned, true);
    const sessions = receipt.files[0]!.sessions;
    const planned = sessions.filter(
      (s) => s.statuses.includes('planned') && !s.error && !s.skipped,
    );
    const removed = cleaned.filter(
      (chat, i) => JSON.stringify(chat) !== JSON.stringify(chats[i]),
    ).length;
    return {
      confirmation: digest,
      planned: planned.length,
      pages: receipt.pages.planned,
      removed,
      redactions: receipt.redactions,
      destinations: planned.map((s) => s.baseSlug),
    };
  }
  if (confirmation !== digest)
    throw new PlannerError('validation', 'The selection changed. Preview it again.');
  let imported = 0,
    unchanged = 0,
    pending = 0,
    verified = 0;
  // Read the first published conversation before handing GBrain the rest.
  for (const batch of [cleaned.slice(0, 1), cleaned.slice(1)]) {
    if (!batch.length) continue;
    try {
      const result = await ingest(batch, false);
      imported += result.pages.imported;
      unchanged += result.pages.skipped;
      pending += result.pages.pending;
      const first = result.slugsTouched[0];
      if (!first || !(await read(first))) break;
      const complete = result.files[0]!.sessions.filter(
        (s) =>
          !s.error &&
          !s.pending &&
          !s.skipped &&
          s.statuses.length &&
          s.statuses.every((status) => status === 'imported' || status === 'skipped'),
      );
      verified += complete.length;
      if (complete.length !== batch.length) break;
    } catch {
      break;
    }
  }
  return { imported, unchanged, pending, remaining: cleaned.length - verified };
}
