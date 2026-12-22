// The one question that can erase the Mac app: did its saved home refuse it as removed?
// Free of Electron, so a plain Node test can ask it against real servers.

/** The code in server/client_versions/contracts.ts. */
const DEVICE_REMOVED_CODE = 'device_removed';

/** Ask the saved home itself. A redirect fails the check: only the saved address can remove
 *  this Mac, never another address it sends the request on to. */
export async function savedHomeRemovedThisMac(
  address: string,
  headers: Record<string, string>,
  fetchFromHome: typeof fetch,
): Promise<boolean> {
  try {
    const response = await fetchFromHome(`${address}/api/meta`, {
      headers,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 410) return false;
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    return body?.error?.code === DEVICE_REMOVED_CODE;
  } catch {
    return false;
  }
}
