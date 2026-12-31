# Linux app update signatures

The app must verify the exact bytes of the Linux update list before trusting the version or the archive checksum. The empty key list rejects every update. The Linux package build writes the list and the archive. It does not sign or publish them.

## One message for the User

After the User agrees, replace both occurrences of COMMIT with the same full reviewed Git commit ID. Check that the script at that link matches the reviewed file. Use only before the app contains keys.

> Open [the reviewed setup file](https://github.com/regularstaff/regular-staff/blob/COMMIT/scripts/linux-keys). The same commit appears in the command. In Terminal on the Mac, run this once and send the two public lines.
>
> ```sh
> (s=$(curl -fsS https://raw.githubusercontent.com/regularstaff/regular-staff/COMMIT/scripts/linux-keys) && /bin/sh -c "$s")
> ```

The User runs setup in person. Agents must never run it with real keys. Allow about two minutes. Check for Passwords, the standard Regular Staff machine installation or Node 22+, and GitHub CLI access to manage environments and secrets. Keep the spare in a personal Passwords entry. Do not send private keys or sign-in details.

## Setup and recovery

1. Before starting, stop release preparation and coordinate with anyone else who can write the secret. The GitHub secret write creates or replaces a value. Only one person runs setup at a time.
2. Open the empty entry before starting the timer. The tool replaces the clipboard for up to 30 seconds. Save the spare. The tool clears the clipboard and requires a fresh copy from Passwords. It checks the public part and clears the clipboard. Only then does it prepare GitHub and make the first key.
3. If setup stops, discard the unused spare and any public lines from that attempt. Start over. Even a failed upload can leave an unused secret. Type `new` only before any app trusts the keys. Never remove published keys to enable setup. After the first successful setup, put the two public values in order in `desktop/src/updates/linux_public_keys.json` before building the first Linux version. Keep the file in later releases.

Clipboard privacy markers are advisory. Other programs in the same account can read the clipboard. Handoff and clipboard history can copy it. Passwords controls its own copy and sync settings. A program with sufficient privileges can inspect memory or control Terminal. If both the tool and its cleanup process die, replace the clipboard immediately with harmless text.

If the signing key is lost, run `sh scripts/linux-keys --reserve` in the trusted checkout with the published pair. Copy the saved password when prompted. Keep the entry. If interrupted, repeat the switch. GitHub now also holds the spare. A switch cannot revoke the first public key in older apps. If the first key was stolen, suspend releases and arrange a trusted replacement that removes it.

## Release job requirements

Use an isolated hosted job for a push to `refs/heads/main` in `regularstaff/regular-staff`. Use the trusted commit and its archive. Name the environment `linux-update-signing` with exactly one deployment branch rule for `main` and no tags. Do not run pull request code or manual inputs. Protect all workflows on main that can name this environment.

Give only the signing step access to `LINUX_UPDATE_SIGNING_KEY`. With shell tracing off, pipe the base64 PKCS#8 value from that step’s environment to the standard input of `node scripts/sign-linux-update.mjs latest-linux.yml`. Save standard output as `latest-linux.yml.sig` (64 raw bytes). Never put the secret in arguments, output, artifacts or files.

Use UTF-8 with LF after each line, including the last. Replace the sample path, version and digest. Use a single archive basename and the base64 SHA-512 of the actual bytes.

```yaml
version: 1.2.3
path: regular-staff.tar.gz
sha512: BASE64
```

If an update needs a newer installed package, pass its minimum version as the third argument to `desktop/scripts/build_linux.mjs`. The build appends one line such as `minimumPackage: 1.2.0` with a final LF. Sign this line with the rest of the list. An older package needs a manual download.

Before publishing the list, signature and archive, verify the signature against the intended active public key, first key 1 and after a switch key 2. A secret name alone proves nothing about the value. The app supplies both pinned base64 SPKI values, its version, the exact list bytes and the detached signature to `verifyLinuxUpdate`. Only a signed list for the expected archive and a newer version supplies a checksum. The app must compare that checksum with the download and again with the bytes read from disk before extraction.

## Disposable checks

Run `npm --prefix desktop run test:updates` and `python3 scripts/linux-key-terminal.py`. The latter runs a private copy with fake GitHub and clipboard processes. Only on a dedicated disposable hosted Mac, `--mac-trial` uses that machine’s clipboard and a pseudo-terminal. It does not open Passwords.

## Enable and check a release

After key setup and User approval, use a separate pull request to remove the leading `false &&` from the Linux publication switch in `.github/workflows/desktop.yml`. Keep the main push conditions. When switching to the reserve, change `activeKey` in `scripts/linux-release.mjs` to 1 in the reviewed change. The manual Linux package workflow checks the same build without signing or publishing.

Check each job in **Desktop app**. **Publish the Mac app as a GitHub Release** reports Mac publication. Linux build, signing and publication can fail independently of Mac. Without both public keys the build supplies no artifact to start signing. Without a verified signature the publisher cannot start.

The publisher waits for the app checks and verified files. It reads back both packages, the archive, the list and the signature from the draft. It publishes only after all five match. Linux never requests latest. For version V, link to `https://github.com/regularstaff/regular-staff/releases/download/linux-vV/Regular-Staff.deb` and the matching `Regular-Staff.rpm`.

## Withdraw a bad version

Return that Linux release to draft in one edit. Leave the tag and Mac release alone. Replace the download links with the previous version and ship a higher fixed version. Leave a failed upload private and use a new run for the next version.

A fresh check sees the previous public Linux release. If neither the app nor the home has an update, the screen says “No update available”. A check already reading withdrawn files can fail and need a retry. Withdrawal cannot remove downloaded files. The launcher recovers after two failed starts of a trial update. An accepted version stays installed until a higher version replaces it. If the app cannot start, install the higher package.
