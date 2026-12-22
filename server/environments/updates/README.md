# Update API

The server updates itself, and each joined machine then updates on its own with a separate state and retry. See [Deployment](../../../docs/deployment.md).

The routes are in `routes.ts`, under `/api`:

- `GET /updates`: the server attempt, the offered release, each machine and the card that clients draw.
- `POST /updates/install`: installs the offered release.
- `POST /updates/attempts/:attempt_id/retry`: retries the server attempt.
- `POST /updates/attempts/:attempt_id/machines/:machine_id/retry`: retries one machine.
- `POST /updates/attempts/:attempt_id/retry-mac`: the older retry for the original Mac.

The types are in `contracts.ts` and `view_contracts.d.ts`, and the card words come from `logic/card.ts`. `installer/` holds the standalone installer.
