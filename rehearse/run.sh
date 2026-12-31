#!/bin/bash
# Throwaway. Runs only on a disposable hosted Mac, with a test certificate.
set -uo pipefail
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || exit 1
R=$PWD; EV=$R/evidence; W=$RUNNER_TEMP/w; B=$RUNNER_TEMP/builds; mkdir -p "$EV" "$W" "$B"
say() { echo "### $(date +%T) $*" | tee -a "$EV/summary.txt"; }
rec() { tee -a "$EV/summary.txt"; }
cd "$W"
cat > c.cnf <<C
[req]
distinguished_name=d
x509_extensions=x
prompt=no
[d]
CN=Sample Test Signer
OU=TESTTEAM01
O=Sample
[x]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
C
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 30 -config c.cnf 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey k.pem -in c.pem -out s.p12 -passout pass:proof
KC=$W/sign.keychain-db; security create-keychain -p proof "$KC"; security unlock-keychain -p proof "$KC"; security set-keychain-settings "$KC"
security import s.p12 -k "$KC" -P proof -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k proof "$KC" >/dev/null 2>&1
security list-keychains -d user -s "$KC" $(security list-keychains -d user | tr -d '"')
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain c.pem
ID=$(security find-identity -p codesigning "$KC" | awk '/Sample Test Signer/{print $2;exit}')
NEWID=com.regularstaff.desktop OLDID=com.khushaljagota.panels.desktop
sign() { codesign --force --deep --timestamp=none -s "$ID" "$1" 2>/dev/null
  codesign --force --timestamp=none -s "$ID" -r="designated => identifier \"$2\" and certificate leaf[subject.OU] = \"TESTTEAM01\"" "$1"; }

cd "$R"
say "builds"
prepare() { # checkout: build unsigned app folder only
  sed -i '' -e "s/\['dmg', 'zip'\]/['dir']/" "$1/desktop/scripts/build_signed.mjs"
  sed -i '' -e 's/notarize: true/notarize: false/' -e 's/^mac:$/mac:\
  identity: null/' "$1/desktop/electron-builder.yml"; }
build() { (cd "$1" && npm ci --prefix web >/dev/null 2>&1; npm ci --prefix desktop >/dev/null 2>&1; (cd web && node node_modules/vite/bin/vite.js build >/dev/null 2>&1)
  node desktop/scripts/build_signed.mjs "$2" "$3" http://127.0.0.1:18769/ > "$EV/build-$2.log" 2>&1; echo "build $2 exit $?"); }
# Throwaway: the code of the page can come late.
cat > "$W/late.py" <<'P'
p='desktop/src/app_scheme.ts'; s=open(p).read(); a="protocol.handle(APP_SCHEME, (request) => {"; assert s.count(a)==1
s=s.replace(a,"protocol.handle(APP_SCHEME, async (request) => {\n    if (/startApp-.*\\.js/.test(request.url)) await new Promise(done => setTimeout(done, Number(process.env.PROOF_LATE ?? 0)));"); open(p,'w').write(s)
P
# Before: staging with 3369 and without 3370.
OLD=$RUNNER_TEMP/before; FROM=4acd49bb52cfc6f192d2657e8e9a52f627a4e7f8; git fetch -q --depth 1 origin $FROM && git worktree add -q "$OLD" $FROM || exit 1
for c in "$R" "$OLD"; do (cd "$c" && python3 "$W/late.py") || exit 1; prepare "$c"; done
build "$OLD" 0.0.100 "$W/old" | rec & build "$R" 0.0.101 "$W/a" | rec & wait
(npm ci --prefix server; npm ci --prefix tests/e2e) >/dev/null 2>&1
[ -f web/dist/index.html ] || exit 1
cp rehearse/loop.ts tests/e2e/_loop.ts
# name, app, starts, delay of the page code
round() { say "$1: $3 starts, page code $4 ms late"; rm -rf "/Applications/Regular Staff.app" "$HOME/Library/Application Support/Regular Staff"; defaults delete $NEWID 2>/dev/null
  sign "$2" $NEWID; ditto "$2" "/Applications/Regular Staff.app"; mkdir -p "$EV/$1"
  (cd tests/e2e && node --experimental-strip-types _loop.ts "$EV/$1" $3 $4) > "$EV/$1/loop.log" 2>&1; grep -v "good example" "$EV/$1/loop.log" | cut -c1-1500 | rec; }
round before "$W/old/dist/mac-arm64/Regular Staff.app" 3 1500
round before-plain "$W/old/dist/mac-arm64/Regular Staff.app" 44 0
round after-late "$W/a/dist/mac-arm64/Regular Staff.app" 6 1500
round after "$W/a/dist/mac-arm64/Regular Staff.app" 44 0
grep -q "bad 0" "$EV/after-late/loop.log" && grep -q "bad 0" "$EV/after/loop.log" && grep -q "bad [1-9]" "$EV/before/loop.log"
