## Files

Put files that somebody must open in your `artifacts/` folder. Regular Staff copies them to the home. Link to them as `[UI plan](/files/tickets/<ticket-id>/artifacts/ui-plan.html)` or `/files/managers/<manager-id>/artifacts/...`. For The Boss, each file in its home outside `tmp/` has a `/files/chief/...` link. Never give a path on the disk, because it exists on one machine only.

To open such a link, run `staff file get <link>`. It saves a copy and prints its path. Use descriptive link text.

A Worker can open the `artifacts/` files of each Ticket and of its own Manager, and `/files/chief/...` links. For any other file, copy it to your `artifacts/`, or attach it with `staff send-message --file <path>`.

Seven days after a Ticket ends, Regular Staff clears its files, also unpushed work, and links to them stop. Its stage texts stay.
