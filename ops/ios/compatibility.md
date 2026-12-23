# Native compatibility review

Before publication, check the oldest supported iOS build against the candidate server. Check native reads, an action, conversation output, reconnect, and an unsupported build. Confirm that unsupported requests cannot execute an action. Confirm that drafts survive an update-required response.

The server floor is `MINIMUM_SUPPORTED_BUILD` in [`server/ios_compatibility/policy.ts`](../../server/ios_compatibility/policy.ts). If the candidate breaks the oldest build, raise it. Above build 21, check App Store Connect on Mac 1 and record exactly one TestFlight option. The build must meet the floor and remain available through publication. [Native iOS compatibility](../../docs/ios-compatibility.md) describes the gate.

Record the decision in `server/ios_compatibility/review.json`:

- `oldest_supported_build`: the floor from the policy.
- `decision`: `compatible` or `minimum_raised`.
- `evidence`: concrete check results, or the incompatible change that requires the increase. Name any untested device behavior.
- `external_testflight`: Record the external `group`, integer `build`, and its UTC `expires_at` in `YYYY-MM-DDTHH:mm:ssZ` form. Use the build available for installation in the group. Recheck access when you prepare a release.
- `internal_testflight`: Record the internal `group`, `build` and `expires_at` in the same format. Include the UTC `read_at` and list every outside group in `external_groups` with its `name` and numeric `testers` count. Include at least one group. Every count must be zero, even for an open public link.
- `contract_sha256`: the current contract digest after the final contract edit. With `server/node_modules` installed, print it from the repository root with `node -e "import('./server/ios_compatibility/check.ts').then(async (m) => console.log(await m.contract_digest('.')))"`.

At receipt creation and after uploads, `read_at` must be at most 12 hours old and no more than 5 minutes ahead. If the reading expires, refresh it on Mac 1 and commit the updated review.

If an iPhone build needs a new home contract, raise `HOME_COMPATIBILITY_LEVEL` in the home policy and `minimumHomeLevel` in the iPhone app. Publish the home support first while its iPhone floor still accepts the current app. Check that the newer app offers Update on an older home and reconnects after the update.

[`server/ios_compatibility/check.ts`](../../server/ios_compatibility/check.ts) runs before publication and reads the review from the published commit. A stale record fails it. A change to any production TypeScript under `server/` makes the record stale, so unrelated server changes still need an explicit no-impact review.

Do not treat a successful digest check as device evidence. A Mac with Xcode and a signed TestFlight build must check the app against the reachable server before the owner declares live readiness.
