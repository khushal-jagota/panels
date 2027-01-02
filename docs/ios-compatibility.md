# Native iOS compatibility

The iPhone app and the home can update at different times. The home declares the earliest app build it accepts, and the app declares the earliest home compatibility level it can use.

Every native request identifies its build, and one server boundary checks it before a read, action or stream. An unsupported app asks for an update from TestFlight and keeps unsent drafts. If the home is too old, the app covers its screens, keeps drafts and queued work, and offers the home's Update action when a release is available. The home reports its level in `/api/meta`. Level 1 is the original contract. Level 2 adds one upload address for photos, videos and files. Level 3 returns from a sign-in to the address that the app names, `regularstaff://` or `panels://`. The app needs level 2.

A home can be new enough for the app and too old for one action. Then only that action is off, and its screen says "Update Regular Staff on your home first" before the press. Each action names what it needs in `HomeNeed`: a home level, or something that each newer home sends. Approve needs a review plan on the Ticket. The app reads the home's level again on each connection.

The home accepts build 43 and later. It sends the same Manager, proposal, page and decision data to all apps. A Manager can have no Project. An agent can be the next Reviewer. The phone draws HTML blocks directly and keeps them when a checklist tick sends the whole page back. It also reads marked links from earlier homes.

For chat and Review messages the app requests `page_links: 1` in its client identity. Each link points to a saved page in its conversation. The phone opens that copy in a sealed frame and uses the sequence and place to send answers. The separate `closed_pages` field tells the home that the app can close a page when its agent asks first.

The [release procedure](../ops/ios/compatibility.md) covers the order of updates. Publication records the minimum with the other client versions. A server edit does not require a separate iPhone review.
