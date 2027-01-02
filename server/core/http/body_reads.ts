/** POST routes that change nothing the owner keeps, so they need no command or write admission. */
const BODY_READ_PATHS = new Set([
  '/api/measures/read',
  '/api/datasets/read',
  '/api/navigation/view/snapshot',
  '/api/notebook/overview',
  '/api/notebook/tree',
  '/api/notebook/pages',
  '/api/notebook/list',
  '/api/notebook/rows',
  '/api/notebook/table',
  // They only ask the machines for totals. A stored one must not start a scan later.
  '/api/conversation/usage/recorded/open',
  '/api/conversation/usage/recorded/refresh',
]);

export function is_body_read(method: string, path: string): boolean {
  return method === 'POST' && BODY_READ_PATHS.has(path);
}
