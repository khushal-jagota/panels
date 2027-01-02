# Check the public Mac update

The Boss starts this run after GitHub publishes the new Mac release and before the User presses Update. It uses a fresh GitHub Apple silicon Mac. It needs no signing account. It cannot publish a release or change the app on another computer.

In the repository, set `version` to the published version without the `mac-v` prefix. Run the following command with the branch that holds this test.

```sh
gh workflow run desktop.yml --ref staging -f public_target="${version:?Set the published Mac version}"
```

Check the version first. An empty value selects the separate [private signing run](private-update-proof.md). The public run starts only **Signed Mac update proof (public)**. The workflow ignores the private feed field. The local test home supplies screens and invented data. The installed app finds the update on GitHub.

Download **signed-update-proof-public** from that run. Compare the source commit in `proof.log` with the selected release commit. Check the starting ZIP hash, the actual offer hash, the signatures and the installed version. Check `windows.log` and the screen captures for unexpected questions, including any from a system process that the observer does not recognize. Check the automatic relaunch, saved work and cleanup before reporting success. The test opens the app again with a debugging port to read the form and settings. This separate inspection does not count as an automatic relaunch.

For rehearsal only, use `0.0.11466` as the target. That starts with the published `desktop-v0.0.11442`. Its feed offers the transition package with the old app ID. The package starts the included 0.0.11466. Only a later target tests the direct path from `mac-v0.0.11466`. If GitHub offers a different package, the test stops. A manual replacement cannot prove this update.
