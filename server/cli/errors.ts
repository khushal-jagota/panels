import { CLI_COMMAND } from './command_name.ts';
import type { CommandDefinition, CommandResult } from './contracts.ts';
import { CliArgument, CliOption } from './declarations.ts';

export class MissingResponseValue extends Error {
  constructor() {
    super('response is missing a required value');
  }
}

export class CliFailure extends Error {
  readonly result: CommandResult;
  /** The server's error, when the server refused the request. */
  readonly refusal: { code: string; message?: string; detail?: unknown } | undefined;
  constructor(
    result: CommandResult,
    options?: { cause?: unknown; refusal?: { code: string; message?: string; detail?: unknown } },
  ) {
    super(result.stderr, options);
    this.result = result;
    this.refusal = options?.refusal;
  }
}
const recovery: Record<string, string> = {
  'send-message': `${CLI_COMMAND} send-message --owner|--chief|--ticket TICKET_ID|--manager MANAGER_ID < MESSAGE_FILE`,
  recap: `${CLI_COMMAND} recap < RECAP_FILE`,
  'ticket propose': `${CLI_COMMAND} ticket propose < PROPOSAL_FILE`,
  'ticket approve': `${CLI_COMMAND} ticket approve TICKET_ID --ceiling STAGE`,
  'ticket move-review': `${CLI_COMMAND} ticket move-review TICKET_ID --to owner < NOTE_FILE`,
  'ticket send-back': `${CLI_COMMAND} ticket send-back TICKET_ID < GUIDANCE_FILE`,
  'ticket create': `${CLI_COMMAND} ticket create < TICKET_FILE`,
  'ticket edit': `${CLI_COMMAND} ticket edit TICKET_ID < EDIT_FILE`,
  'ticket assign': `${CLI_COMMAND} ticket assign TICKET_ID --manager MANAGER_ID|--chief`,
  'ticket show': `${CLI_COMMAND} ticket show [TICKET_ID] [PART_NAMES...]`,
  'manager create': `${CLI_COMMAND} manager create --title TEXT --project-id PROJECT_ID`,
  'manager archive': `${CLI_COMMAND} manager archive MANAGER_ID`,
  'manager delete': `${CLI_COMMAND} manager delete MANAGER_ID --yes [--tickets-to chief|MANAGER_ID | --delete-tickets]`,
  'manager set': `${CLI_COMMAND} manager set MANAGER_ID FIELD < VALUE_FILE`,
  'manager show': `${CLI_COMMAND} manager show [MANAGER_ID] [PART_NAMES...]`,
  'project set': `${CLI_COMMAND} project set PROJECT_ID FIELD < VALUE_FILE`,
  'page edit': `${CLI_COMMAND} page schema`,
  'review-page preview': `${CLI_COMMAND} review-page guide`,
  'review-page save': `${CLI_COMMAND} review-page guide`,
  'page show': `${CLI_COMMAND} page show --manager MANAGER_ID|--chief`,
  'skill edit': `${CLI_COMMAND} skill edit NAME --description TEXT < SKILL_FILE`,
  'structure preview': `${CLI_COMMAND} structure schema`,
  'structure save': `${CLI_COMMAND} structure schema`,
  'structure answer': `${CLI_COMMAND} structure show MESSAGE_ID --out DIR`,
  'worker-type save': `${CLI_COMMAND} worker-type save < RECORD_FILE`,
  'worker-type skill': `${CLI_COMMAND} worker-type skill WORKER_TYPE --description TEXT < SKILL_FILE`,
};
export function command_path(command: CommandDefinition): string {
  return [CLI_COMMAND, ...command.path].join(' ');
}
export function command_shape(command: CommandDefinition): string {
  const override = recovery[command.path.join(' ')];
  if (override) return override;
  const options = command.inputs.filter(
    (input): input is CliOption => input instanceof CliOption && !input.hidden,
  );
  const parts = [command_path(command)];
  for (const input of options.filter((option) => option.mandatory)) {
    const value = /<([^>]+)>|\[([^\]]+)\]/.exec(input.flags);
    parts.push([input.long ?? input.short, ...(value ? [value[1] ?? value[2]] : [])].join(' '));
  }
  if (options.some((option) => !option.mandatory)) parts.push('[OPTIONS]');
  for (const input of command.inputs) {
    if (input instanceof CliArgument)
      parts.push(
        (input.required ? input.name() : `[${input.name()}]`) + (input.variadic ? '...' : ''),
      );
  }
  return parts.join(' ');
}
export function human_error(
  command: CommandDefinition,
  message: string,
  exit_code = 1,
  options: { recovery?: string | null; no_route?: string } = {},
): CommandResult {
  const line = message
    .replace(/^error:\s*/, '')
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ');
  let stderr = 'error: ' + line + '\n';
  if (options.no_route !== undefined) stderr += options.no_route + '\n';
  else {
    const shape =
      options.recovery === null
        ? undefined
        : (options.recovery ??
          (/(?:^|[`'" ])(?:panels|staff)(?:[ `]|$)/.test(line)
            ? undefined
            : command_shape(command)));
    if (shape !== undefined) stderr += 'Use: ' + shape + '\n';
  }
  return { exit_code, stdout: '', stderr };
}
