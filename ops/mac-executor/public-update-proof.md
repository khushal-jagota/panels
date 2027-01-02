# Check the public joined Mac update

After publication and before the User presses Update, The Boss runs the installed update on two disposable GitHub Macs. Each has a local home and a joined machine. The test uses public server releases, including their original signed Mac programs. It has no signing or publishing step.

Use the staging revision that includes this check and the folder move. Set `target` to the complete published `server-…` tag. The first run starts with the public version from January 1. Its fresh installer already uses the new folders. The second starts with the last public installer that uses the old home and joined data folders. Only the second can prove that both folders moved.

```sh
check_joined_mac() {
  gh workflow run typescript-first-install.yml --ref staging \
    -f replay_system=darwin -f replay_from="${1:?Starting server tag required}" \
    -f replay_to="${target:?Published server tag required}"
}
check_joined_mac server-5cd3f7c4a4af5bf9ac4756e53078197a6b6b9637-53183927773-1
```

Wait for the first run to finish. A second dispatch on the same branch cancels a running check.

```sh
check_joined_mac server-e43fbfd7d0495f624578a3a1c3d469ab94cfb420-52411881175-2
```

The test downloads the selected publication and packages from GitHub. A local copy of the release list offers only that target through the normal Update screen. This isolates the selection from later releases. It does not check which version the live feed offers.

For each run, download **manual-replay-darwin**. Check both tags and hashes in `qualification-inputs.json`. Check the Developer ID team and the original and joined bundle hashes in `mac-launcher-signatures.json`. In `public-update.json`, compare the initial and final folders, service programs and process IDs. Check for HTTP 200 and a completed conversation with a file. Check cleanup in `proof.json`.

Read the Contacts result in `public-update.json` separately. The signed Messages helper asks for Contacts through Connections on the disposable Mac. The test tries to accept the system dialog and reads the permission again after Update. If the Mac does not grant access before Update, the result is inconclusive. Lost access does not fail the update check.

If the check fails, keep the run link and report the last phase. Check the home revision, joined build and file result after the failure. A recovery error means the run did not prove the old machine still works. A working old machine does not turn a failed update into a pass.

For the rehearsal before publication, use the code before the folder move and the two latest public tags at that point.

```sh
target=server-5cd3f7c4a4af5bf9ac4756e53078197a6b6b9637-53183927773-1
check_joined_mac server-65ddd69ed7e09fd3996baa812f81712751504eb7-52950806213-2
```

This pair cannot prove the next release's folder move or the new joined app identifier.
