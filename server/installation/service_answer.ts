import type { ReleaseExecution } from '../environments/release/contracts.ts';
import type { HomeCommand } from './contracts.ts';

type CommandResult = Awaited<ReturnType<HomeCommand>>;

/** launchd or systemd did not answer. This never means that a service is not there. */
export class ServicesDidNotAnswer extends Error {
  constructor(detail: string) {
    super(
      'The part of this computer that starts and stops programs does not answer. Log in to this computer again with the same account, then try again. If that does not help, restart the computer.',
      { cause: detail },
    );
  }
}
/** The result of a question to launchd or systemd, or an error when it is no answer. */
export async function service_answer(
  question: Promise<CommandResult>,
  is_answer: (result: CommandResult) => boolean,
  execution: ReleaseExecution,
): Promise<CommandResult> {
  let result: CommandResult;
  try {
    result = await question;
  } catch (error) {
    execution.signal.throwIfAborted();
    throw new ServicesDidNotAnswer(error instanceof Error ? error.message : String(error));
  }
  if (!is_answer(result)) throw new ServicesDidNotAnswer(result.stderr || `code ${result.code}`);
  return result;
}
