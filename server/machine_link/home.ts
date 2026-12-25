import type { Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { mark_machine_code_connection } from '../core/http/machine_code_connection.ts';
import { MachineLink, type MachineLinkEnd } from './multiplexer.ts';

export interface AcceptedMachineLink {
  /** Never fails. `on_purpose` is true after `close()` and after a stop of the home. */
  readonly closed: Promise<MachineLinkEnd>;
  close(): void;
}
/**
 * Serves the requests that machine code sends back over this open stream to its computer. They
 * can use only the routes of machine code, and only as this machine.
 */
export function accept_machine_link(
  http_server: HttpServer,
  stream: Duplex,
  machine_id: string,
): AcceptedMachineLink {
  const link = new MachineLink(stream, (connection) => {
    mark_machine_code_connection(connection, { machine_id });
    http_server.emit('connection', connection);
  });
  const home_closes = () => link.close_when_unused('The home stopped.');
  http_server.once('close', home_closes);
  void link.closed.then(() => http_server.off('close', home_closes));
  return { closed: link.closed, close: () => link.close('The home closed the link.') };
}
