/** The services that GBrain cannot read itself. */
import { read_quo } from './quo.ts';
import { read_x } from './x.ts';
import type { AskService, Reader, ReadResult } from './contracts.ts';

export { ReadRefused } from './contracts.ts';
export type { AskService, ReadResult, SourcePage } from './contracts.ts';

const READERS: Readonly<Record<string, Reader>> = { twitter: read_x, quo: read_quo };

export async function read_service(
  service: string,
  ask: AskService,
  last_read: unknown,
  now: number,
): Promise<ReadResult> {
  if (!Object.hasOwn(READERS, service)) throw new Error(`GBrain reads ${service} itself.`);
  return await READERS[service]!(ask, last_read, now);
}
