/** The way of the service calls of an agent or a running command from a machine to the home, beside its ordered writes. */
export const SERVICE_CALL_PATH = '/api/executor/service-calls';
/** The IPC operation of the agent's command. */
export const SERVICE_CALL_OPERATION = 'service.call';
/** Only these. Another write must keep its order in the chat and survive a broken link. */
export const SERVICE_RUN_PATH = '/api/connections/run';
/** Each start that works makes a new cloud task, so it goes out one time. */
export const CLOUD_START_PATH = '/api/cloud-starts';
const SERVICE_CALL_ROUTES: readonly string[] = [
  SERVICE_RUN_PATH,
  '/api/connections/files',
  CLOUD_START_PATH,
];
/** What a running command can read: the accounts, their tools, and the file of a result. */
const SERVICE_READS = /^\/(?:api\/connections(?:\/|$)|files\/connections\/)/;
export const is_service_read = (path: string): boolean =>
  SERVICE_READS.test(new URL(path, 'http://home').pathname);
export const is_service_call = (method: string, path: string): boolean =>
  method === 'POST' && SERVICE_CALL_ROUTES.includes(path);
