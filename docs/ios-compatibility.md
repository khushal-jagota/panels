# Native iOS compatibility

The iPhone app and the home can update at different times. The home declares the earliest app build it accepts, and the app declares the earliest home compatibility level it can use.

Every native request identifies its build, and one server boundary checks it before a read, action or stream. An unsupported app asks for an update from TestFlight and keeps unsent drafts. If the home is too old, the app covers its screens, keeps drafts and queued work, and offers the home's Update action when a release is available. The home reports its level in `/api/meta`. Level 1 is the original contract. Level 2 adds one upload address for photos, videos and files.

A check before publication requires a fresh compatibility review when backend code changes. A signed-device check is a separate release step. The [release procedure](../ops/ios/compatibility.md) explains the checks and the review record.

The code is in `server/ios_compatibility/` and `ios/Panels/Core/Networking/`. The review record is `server/ios_compatibility/review.json`.
