/** Fixed, driver-neutral backend failures safe to surface on a Ticket without provider details. */
export type SafeBackendFailureCause =
  'output_line_limit' | 'resume_option_unsupported' | 'mac_folder_refused';

export const OUTPUT_LINE_LIMIT_REASON =
  'Agent output exceeded the 50 MiB line limit. Regular Staff closed the connection.';
export const RESUME_OPTION_UNSUPPORTED_REASON =
  'The installed agent CLI rejected resume without history. Update the CLI to resume this conversation.';
export const MAC_FOLDER_REFUSED_REASON =
  'macOS did not let Regular Staff open the working folder. On the Mac, open System Settings → Privacy & Security → Files and Folders and allow it. Then send the message again.';

const SAFE_BACKEND_FAILURES: readonly (readonly [SafeBackendFailureCause, string])[] = [
  ['output_line_limit', OUTPUT_LINE_LIMIT_REASON],
  ['resume_option_unsupported', RESUME_OPTION_UNSUPPORTED_REASON],
  ['mac_folder_refused', MAC_FOLDER_REFUSED_REASON],
];

/** Recognize only exact fixed sentences so arbitrary remote text never becomes trusted Ticket text. */
export function read_safe_backend_failure(
  detail: unknown,
): { readonly cause: SafeBackendFailureCause; readonly sentence: string } | null {
  if (typeof detail !== 'string') return null;
  const trimmed = detail.trim();
  for (const [cause, sentence] of SAFE_BACKEND_FAILURES)
    if (trimmed === sentence) return { cause, sentence };
  return null;
}
