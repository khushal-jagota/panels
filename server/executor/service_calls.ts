/** The way of an agent's service calls from a machine to the home, beside its ordered writes. */
export const SERVICE_CALL_PATH = '/api/executor/service-calls';
/** The IPC operation of the agent's command. */
export const SERVICE_CALL_OPERATION = 'service.call';
/** Only these. Another write must keep its order in the chat and survive a broken link. */
export const SERVICE_RUN_PATH = '/api/connections/run';
const SERVICE_CALL_ROUTES: readonly string[] = [SERVICE_RUN_PATH, '/api/connections/files'];
export const is_service_call = (method: string, path: string): boolean =>
  method === 'POST' && SERVICE_CALL_ROUTES.includes(path);
