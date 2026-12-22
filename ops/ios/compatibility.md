# Native compatibility review

Before publication, check the oldest supported iOS build against the candidate server. Check native reads, an action, conversation output, reconnect, and an unsupported build. Confirm that unsupported requests cannot execute an action. Confirm that drafts survive an update-required response.

The server floor is `MINIMUM_SUPPORTED_BUILD` in [`server/ios_compatibility/policy.ts`](../../server/ios_compatibility/policy.ts). If the candidate breaks the oldest build, raise it. Check App Store Connect before publication. Confirm that testers in the external group can install a build at or above the required floor. [Native iOS compatibility](../../docs/ios-compatibility.md) describes the gate.

Record the decision in `server/ios_compatibility/review.json`:

- `oldest_supported_build`: the floor from the policy.
- `decision`: `compatible` or `minimum_raised`.
- `evidence`: concrete check results, or the incompatible change that requires the increase. Name any untested device behavior.
- `external_testflight`: required above the pre-external floor of build 21. Record the external `group`, integer `build`, and its UTC `expires_at` in `YYYY-MM-DDTHH:mm:ssZ` form. Use the build available for installation in the group. Recheck access when you prepare a release.
- `contract_sha256`: the current contract digest after the final contract edit. With `server/node_modules` installed, print it from the repository root with `node -e "import('./server/ios_compatibility/check.ts').then(async (m) => console.log(await m.contract_digest('.')))"`.

If an iPhone build needs a new home contract, raise `HOME_COMPATIBILITY_LEVEL` in the home policy and `minimumHomeLevel` in the iPhone app. Publish the home support first while its iPhone floor still accepts the current app. Check that the newer app offers Update on an older home and reconnects after the update.

[`server/ios_compatibility/check.ts`](../../server/ios_compatibility/check.ts) runs before publication and reads the review from the published commit. A stale record fails it. A change to any production TypeScript under `server/` makes the record stale, so unrelated server changes still need an explicit no-impact review.

Do not treat a successful digest check as device evidence. A Mac with Xcode and a signed TestFlight build must check the app against the reachable server before the owner declares live readiness.
