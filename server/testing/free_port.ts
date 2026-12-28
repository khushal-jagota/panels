import { randomInt } from 'node:crypto';
import { probe_loopback_port } from '../core/http/loopback_port.ts';

/**
 * Linux and macOS take the port of an outgoing connection, or of a listener that names none, only
 * from 32768 up. So no such port of another test can take this one during a case.
 */
export async function free_loopback_port(): Promise<number> {
  for (;;) {
    const port = randomInt(20_000, 32_768);
    const free = await probe_loopback_port(port).then(
      () => true,
      () => false,
    );
    if (free) return port;
  }
}
