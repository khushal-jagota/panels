/** The way of the service calls of an agent or a running command from a machine to the home, beside its ordered writes. */
export const SERVICE_CALL_PATH = '/api/executor/service-calls';
/** Direct, single-try delivery of a copied MCP connection's secret from a machine to the home. */
export const CONNECTION_COPY_PATH = '/api/executor/connection-copy';
/** A workflow command sends its HTTP write as the running attempt. */
export const COMMAND_REQUEST_PATH = '/api/command-runs/request';
/** The IPC operation of the agent's command. */
export const SERVICE_CALL_OPERATION = 'service.call';
/** The machine and the home keep a copy of each ordered write. A key, and words that can hold one, do not go as one. */
export const MEMORY_SEARCH_KEY_PATH = '/api/memory/search-key';
export const MEMORY_PARTS_PATH = '/api/memory/parts';
/** Only these. Another write must keep its order in the chat and survive a broken link. */
export const SERVICE_RUN_PATH = '/api/connections/run';
const SERVICE_CALL_ROUTES: readonly string[] = [
  SERVICE_RUN_PATH,
  '/api/connections/files',
  MEMORY_SEARCH_KEY_PATH,
  MEMORY_PARTS_PATH,
];
/** Connected service reads: the accounts, their tools, and the file of a result. */
const SERVICE_READS = /^\/(?:api\/connections(?:\/|$)|files\/connections\/)/;
export const is_service_read = (path: string): boolean =>
  SERVICE_READS.test(new URL(path, 'http://home').pathname);
export const is_service_call = (method: string, path: string): boolean =>
  method === 'POST' && SERVICE_CALL_ROUTES.includes(path);
