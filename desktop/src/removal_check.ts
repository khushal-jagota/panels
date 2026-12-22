/** The same code as in server/client_versions/contracts.ts. */
const DEVICE_REMOVED_CODE = 'device_removed';

/** A redirect must fail this check, since only the saved address may remove this Mac. */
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
