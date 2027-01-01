# Desktop app signing

The desktop app workflow (`.github/workflows/desktop.yml`) signs the macOS app with a Developer ID, notarizes it, and staples it. It needs two things from the Blue Door Labs Apple team (`FB99BBDJBA`): a Developer ID Application certificate and an App Store Connect API key. Notarization can use the team key that TestFlight already uses. The certificate expires on 2027-12-22. Do the steps again before that date, or when a secret is lost.

Only the Account Holder can create a Developer ID certificate. Do the steps on a Mac.

The bundle identifier is `com.regularstaff.desktop`. macOS ties notification, microphone and Screen Recording permissions to it. Do not change it.

## Never delete the last `desktop-v` release

Apps from before 2027 have the ID `com.khushaljagota.panels.desktop`. They accept only a package with that ID, and they look only at releases with a `desktop-v` tag. The newest `desktop-v` release holds that package, with the complete new app inside. It brings such an app to the new ID, also after years.

- Keep that release and its files on GitHub for good. Never delete it, make it a draft or mark it as a prerelease.
- Do not make another `desktop-v` release. The workflow makes one only until a `mac-v` release and that package are both public. It publishes the first `mac-v` release only after GitHub shows the package as public with both files.
- If a publication stops with an error, run the failed job again. It makes a draft that stayed from the failed try new (`desktop/scripts/publish_mac.mjs`).
- All later releases have a `mac-v` tag and only the new ID.
- Keep the project under 1,000 releases of all kinds. GitHub lists only the first 1,000 and answers page 11 with an error. Older installed copies ask for that page as soon as page 10 is full, and then find no update. They cannot learn another way. Newer copies stop after page 10. Deleting a release needs a yes of Khushal.

If Apple or a new certificate changes the team ID, an old app also refuses this package.

## 1. Make the Developer ID Application certificate

1. Open Keychain Access. Select Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority.
2. Type your email, select "Saved to disk", and save the request file.
3. Open developer.apple.com → Certificates, IDs & Profiles → Certificates → "+".
4. Select "Developer ID Application", then the G2 Sub-CA. Upload the request file.
5. Download the certificate and double-click it. Keychain Access installs it.
6. In Keychain Access → My Certificates, find "Developer ID Application: Blue Door Labs (FB99BBDJBA)".
7. Right-click it → Export. Save it as `DeveloperID.p12` with a strong password. Keep the password in your password manager.

## 2. Make the notarization key

If you still have the `.p8` file of the TestFlight API key, you can use it and skip to step 3.

1. Open App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys.
2. Select "+". Name it "Panels notarization" and give it the Developer role.
3. Download the `.p8` file. Apple lets you download it only once.
4. Write down the Key ID and the Issuer ID from that page.

## 3. Give them to CI

Run these commands in a terminal on your Mac. They store the values as GitHub secrets of `regularstaff/regular-staff`. Nobody can read a secret back, and pull requests from forks do not receive them.

```sh
base64 -i DeveloperID.p12 | gh secret set MAC_DEVELOPER_ID_P12_BASE64 -R regularstaff/regular-staff
gh secret set MAC_DEVELOPER_ID_P12_PASSWORD -R regularstaff/regular-staff      # paste the .p12 password
gh secret set APPLE_NOTARY_API_KEY_P8 -R regularstaff/regular-staff < AuthKey_XXXXXXXXXX.p8
gh secret set APPLE_NOTARY_API_KEY_ID -R regularstaff/regular-staff            # paste the Key ID
gh secret set APPLE_NOTARY_API_ISSUER_ID -R regularstaff/regular-staff         # paste the Issuer ID
```

Then delete `DeveloperID.p12` and the `.p8` from Downloads. Keep copies in your password manager.
