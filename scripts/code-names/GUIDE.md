# Change the old name in our code

This tool changes "Panels" to "Regular Staff" in names and comments that only our code uses. It never changes a text in quotes. Use it when the Manager starts step 7 of the rename plan.

- `code_names.mjs`: the tool. `code` is the server, the web app and the Mac app (step 7b). `iphone` is the Swift code (step 7c).
- `names.json`: the names that change, and the names that stay.
- Keep any setting that a separate test program passes to an installed app or home. Changing its name can send a test to the real home.

The commands below use `TOOL` for the folder with these two files. Before step 7a, that is a copy in `$TMPDIR`. After it, that is the folder in `scripts/`. Run each command in the root of the checkout. For `code`, first run `scripts/dev npm --prefix server ci`.

## The rename on `staging` (one time for each part)

1. Start a new branch from the newest `staging`.
2. `node TOOL/code_names.mjs rename code`
3. `git commit -qam "Use the new product name in names that only our code uses"`. **Put nothing else in this commit.** The other branches use it.
4. `node TOOL/code_names.mjs check code HEAD~1 HEAD`. It must say GOOD.
5. Look at the places that step 2 printed. Repair them by hand in a **second** commit.
6. Run the type checks and tests. Open the pull request.
7. Merge it with a merge commit, **not with squash**. Then the rename commit stays alone. Give its number to the Workers of the open branches.

If `staging` changed before the merge, merge `staging` into your branch and run `rename` again. Commit the result apart.

For the iPhone, use `iphone` in place of `code`. Then `web/tests/motion.test.ts` needs the new name `RegularStaffTiming` by hand.

## A branch that is still open

`RENAME` is the number of the rename commit from above.

1. `git merge RENAME~1`. This is `staging` from just before the rename. Repair conflicts as usual. They have nothing to do with the names.
2. `node TOOL/code_names.mjs join code RENAME`. It checks the rename commit, runs the script on your branch, commits, and tells Git that your branch already has the rename.
3. `git merge origin/staging`, as usual.
4. Run the type checks and tests.

**Do not run `rename` on the branch and then merge.** I tried it. Git reports a conflict where the branch changed a line next to a renamed line.

A Ticket branch below a large branch does the same after the large branch. Its `RENAME` is the rename commit on that large branch.

If both parts are on `staging`, do steps 1 and 2 for the older rename commit first, then for the other.

## If something stops or does not fit

- **"… is not in names.json".** The tool found a new name and changed no file. Find each use of it. If another program, an older version, saved data or a page reads it, add it to `stay`. If only our code uses it, add it to `change` with the new name. If you are not sure, use `stay`. Commit `names.json` and run the command again.
- **"… is now also a field of an object".** A field can be saved or sent. Write the field and the variable apart, for example `{ reachPanels: reach }`, or put the name in `stay`.
- **A conflict in step 1.** It is a normal conflict between two changes. Keep the old name there. Step 2 changes it.
- **A conflict in step 3.** It comes from work after the rename. Keep the new name. Then run `rename` again. It must say "Nothing to change".
- **"Put changes by hand in another commit".** The rename commit holds more than the script made. Do not use `join` with it, because those changes would be lost on your branch.
- **A type check fails on an old name.** New work still used it. Run `rename` again.

## What was tried (25 December 2026, on throwaway copies)

`staging` a3d76298d, "Panels in the cloud" 78c418424, "Self-improving Panels" c8c157428, and the iPhone branch for Connections 2554b9ed1.

| Branch | Conflicts without the script | Script on both, then merge | With `join` |
|---|---|---|---|
| Panels in the cloud | 3 in 2 files | 3 in 2 files | 0 |
| Self-improving Panels | 7 in 6 files | 7 in 6 files | 0 |
| iPhone for Connections | 8 in 5 files | 21 in 17 files | 0 |

Without the script, new lines of a branch also keep old names that no longer exist. Then the code does not build.

After `join`, the type checks of server, web and Mac app pass on both large branches. The changed tests also pass: 160 server and 26 web tests on "Panels in the cloud", 175 and 26 on "Self-improving Panels". A second run changes nothing.

**Not tried:** a build of the iPhone app. This computer cannot build it. The iPhone workflow on GitHub must prove it.
