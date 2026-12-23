/** The same code as in server/client_versions/contracts.ts. */
export const DEVICE_REMOVED_CODE = 'device_removed';

/**
 * A redirect must fail this check, since only the saved address may remove this Mac. The answer is
 * about the server that was asked, so it counts only while the app still holds that server.
 */
export async function savedHomeRemovedThisMac(
  address: string,
  headers: Record<string, string>,
  fetchFromHome: typeof fetch,
  stillHeld: () => boolean,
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
    return body?.error?.code === DEVICE_REMOVED_CODE && stillHeld();
  } catch {
    return false;
  }
}
