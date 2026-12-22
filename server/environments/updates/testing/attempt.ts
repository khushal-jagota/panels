/** A complete saved record of an update that waits for its installer. */
export function saved_attempt(
  attempt: { attempt_id: string; from_sha: string; to_sha: string } & Record<string, unknown>,
): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    state: 'installing',
    created_at: now,
    updated_at: now,
    release: {
      artifact_source: 'github-release',
      publication_run_id: 1,
      artifact_id: 2,
      proof_artifact_id: 3,
      manifest: {
        app_sha: attempt.to_sha,
        source_digest: '',
        artifact_digest: '',
        runtime_contract: null,
      },
      archive_sha256: '',
      schema_floor: '',
      expires_at: null,
    },
    steps: {},
    ...attempt,
  };
}
