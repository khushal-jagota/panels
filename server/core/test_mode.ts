/** A reader process imports this for each search, so it stays apart from the large configuration. */
import { PlannerError } from './contracts.ts';

export function parseConfigBoolean(
  value: unknown,
  key: string,
  source = String(value).trim(),
): boolean {
  if (typeof value === 'boolean') return value;
  const text = source.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  throw new PlannerError('validation', `invalid boolean for ${key}: ${JSON.stringify(value)}`);
}
/** The I/O guards use the same environment-only test setting as loadConfig. */
export function testModeFromEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseConfigBoolean(env.PLAN_TEST_MODE ?? '0', 'test_mode');
}
