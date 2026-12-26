/** How the home and a machine read the request of an agent's command. */
import { isAbsolute } from 'node:path';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { ActionRequest, ConnectionScript } from './contracts.ts';

export const invalid = (message: string): PlannerError => new PlannerError('validation', message);

export function text(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${key} is required.`);
  return value.trim();
}
export function optional_text(body: Record<string, unknown>, key: string): string | null {
  return body[key] == null ? null : text(body, key);
}
function script(value: unknown): ConnectionScript | null {
  if (value == null) return null;
  if (!is_record(value)) throw invalid('script must be an object.');
  const sha256 = text(value, 'sha256');
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw invalid('script.sha256 is not a SHA-256.');
  const script_id = text(value, 'script_id');
  // The home runs its own scripts itself, and their IDs are never a path.
  if (!isAbsolute(script_id)) throw invalid('script.script_id must be the full path of a file.');
  return { script_id, name: text(value, 'name'), sha256 };
}
export function action_request(body: Record<string, unknown>): ActionRequest {
  if (!is_record(body.input)) throw invalid('input must be a JSON object.');
  return {
    account: text(body, 'account'),
    tool: optional_text(body, 'tool'),
    input: body.input,
    script: script(body.script),
  };
}
