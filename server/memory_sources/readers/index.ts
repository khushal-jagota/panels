/** The services that GBrain cannot read itself. */
import { read_circleback } from './circleback.ts';
import { read_quo } from './quo.ts';
import { read_x } from './x.ts';
import type { AskService, Reader, ReadPart } from './contracts.ts';

export { ServiceRefused } from './contracts.ts';
export type { AskService, ReadPart } from './contracts.ts';
export { failed_items } from './parts.ts';

const READERS: Readonly<Record<string, Reader>> = {
  twitter: read_x,
  quo: read_quo,
  circleback: read_circleback,
};

export function read_service(
  service: string,
  ask: AskService,
  last_read: unknown,
  now: number,
  time_zone: string,
): AsyncGenerator<ReadPart> {
  if (!Object.hasOwn(READERS, service)) throw new Error(`GBrain reads ${service} itself.`);
  return READERS[service]!(ask, last_read, now, time_zone);
}
