import assert from 'node:assert/strict';

/** A new home opens in its setup. This ends the setup as the last Continue of a person does. */
export async function finish_home_setup(url: string): Promise<void> {
  const response = await fetch(url + '/api/home-setup/finish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(10_000),
  });
  const answer = await response.text();
  // A release from before the setup has no such route.
  if (response.status === 404) return;
  assert.equal(response.status, 200, `The home did not finish its setup: ${answer}`);
  assert.deepEqual(JSON.parse(answer), { unfinished_step: null });
}
