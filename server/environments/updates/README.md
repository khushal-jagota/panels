# Update API

The server updates itself, and each joined machine then updates on its own with a separate state and retry. See [Deployment](../../../docs/deployment.md).

The routes are in `routes.ts`, under `/api`:

- `GET /updates`: the server attempt, the offered release, each machine and the card that clients draw.
- `POST /updates/install`: installs the offered release.
- `POST /updates/attempts/:attempt_id/retry`: retries the server attempt.
- `POST /updates/attempts/:attempt_id/release-page-seen`: takes the card of [the page of the release](../../../docs/what-has-changed.md) away on each device.
- `POST /updates/attempts/:attempt_id/machines/:machine_id/retry`: retries one machine.

The types are in `contracts.ts` and `view_contracts.d.ts`, and the card words come from `logic/card.ts`. `installer/` holds the standalone installer.
