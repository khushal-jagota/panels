# iPhone build

For this release only, send build 43 to TestFlight first. The User installs it and checks live pages on the current home. Then update the home. Build 42 cannot open the updated home.

After this release, use the normal release order. The home has one minimum iPhone build in `server/ios_compatibility/policy.ts`. If a change breaks the supported app, raise the minimum to the first build that works. Do not add code for old builds. If other people use the app, make the update available to them before the cutoff.

Keep the signed iPhone check. Server changes need no separate iPhone review, digest or TestFlight record.
